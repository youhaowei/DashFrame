import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { it, expect, vi, afterEach } from "vite-plus/test";
import { fetchStandaloneTable, parseAllowedHosts } from "./standalone";
import { requestPublic } from "./public-request";

vi.mock("node:dns/promises", { spy: true });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("releases the caller while DNS is still pending", async () => {
  const timeout = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(timeout.signal);
  vi.mocked(lookup).mockImplementationOnce(() => new Promise<never>(() => {}));
  const result = fetchStandaloneTable(
    "https://example.org",
    randomUUID(),
    new Set(),
  );
  timeout.abort(new Error("deadline"));
  await expect(result).rejects.toThrow("deadline");
});

it("permits only an operator-selected private socket and validates each redirect and DNS result", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/redirect")
      res.writeHead(302, { location: "http://127.0.0.2:4320/" }).end();
    else if (req.url === "/dns")
      res.writeHead(302, { location: "http://localhost:4320/" }).end();
    else if (req.url === "/sparse")
      res.end(
        JSON.stringify(
          Array.from({ length: 10000 }, (_, index) => ({
            nested: { [index % 101]: 1 },
          })),
        ),
      );
    else res.end('[{"week":"W1","runs":12}]');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("missing port");
    const host = "127.0.0.1:" + address.port;
    const base = "http://127.0.0.1:" + address.port;
    const allowed = parseAllowedHosts(host + ",localhost:4320");
    const id = randomUUID();
    expect((await fetchStandaloneTable(base, id, allowed)).rowCount).toBe(1);
    await expect(
      fetchStandaloneTable(base + "/sparse", id, allowed),
    ).rejects.toThrow(/too large after flattening/);
    for (const target of [
      base + "/redirect",
      base + "/dns",
      "http://127.0.0.1:4320/",
      "https://100.64.0.1:4320/",
    ])
      await expect(fetchStandaloneTable(target, id, allowed)).rejects.toThrow(
        /not allowed/,
      );
    await expect(
      fetchStandaloneTable(base, id, parseAllowedHosts()),
    ).rejects.toThrow(/not allowed/);
    // What a person types never inherits the operator's exceptions.
    vi.stubEnv("DASHFRAME_REST_ALLOWED_HOSTS", host);
    const options = { signal: AbortSignal.timeout(5000), maxBytes: 1000 };
    await expect(requestPublic(new URL(base), options)).rejects.toThrow(
      "REST_ADDRESS_PRIVATE",
    );
    // A public name that resolves to a private address, alone or among others.
    for (const addresses of [
      ["127.0.0.1"],
      // oxlint-disable-next-line sonarjs/no-hardcoded-ip -- fixtures, never dialed
      ["93.184.215.14", "10.0.0.1"],
    ]) {
      vi.mocked(lookup).mockImplementationOnce((async () =>
        addresses.map((address) => ({ address, family: 4 }))) as never);
      await expect(
        requestPublic(
          new URL(`http://rebind.example.com:${address.port}/`),
          options,
        ),
      ).rejects.toThrow("REST_ADDRESS_PRIVATE");
    }
  } finally {
    server.close();
  }
});
it("rejects wildcard, range, implicit port and path entries", () => {
  for (const value of [
    "*",
    "*.internal:4320",
    "127.0.0.1/32",
    "127.0.0.1",
    "localhost:4320/path",
  ])
    expect(() => parseAllowedHosts(value)).toThrow();
});
