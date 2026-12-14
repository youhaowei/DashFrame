import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { it, expect, vi, afterEach } from "vite-plus/test";
import { fetchStandaloneTable, parseAllowedHosts } from "./standalone";
import { makeRestConnector, noopResolver } from "./connector";

afterEach(() => vi.unstubAllEnvs());
it("permits only an operator-selected private socket and validates each redirect and DNS result", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/redirect")
      res.writeHead(302, { location: "http://127.0.0.2:4320/" }).end();
    else if (req.url === "/dns")
      res.writeHead(302, { location: "http://localhost:4320/" }).end();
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
    vi.stubEnv("DASHFRAME_REST_ALLOWED_HOSTS", host);
    await expect(
      makeRestConnector(noopResolver, { endpoint: base }).query("", id),
    ).rejects.toThrow(/private/);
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
