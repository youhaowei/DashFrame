import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { openLocalProject } from "@dashframe/server-core";

import {
  createDashframeServer,
  localWebAppHref,
  type DashframeServer,
} from "./app";

/**
 * The runtime reply tells a client where Convex is. A proxied client cannot be
 * served the address requests arrive on, and a direct client must not be served
 * its own page origin — so the server names its address explicitly or falls
 * back to the one it was reached on.
 */

const token = "public-origin-token";
const proxyOrigin = "https://proxy-qa.localhost";
const otherOrigin = "https://other-qa.localhost";

describe("public origin validation", () => {
  // These reject inside createDashframeServer before it starts anything, so
  // they need no project and no Convex backend.
  it.each([
    "not a url",
    "https://proxy.localhost/api",
    // This round-trips through URL.origin, so only a scheme check rejects it.
    "ws://example.com",
  ])("refuses %j before starting anything", async (value) => {
    await expect(
      createDashframeServer({
        project: { dir: "/nonexistent", workspaceId: "w", name: "n" },
        authToken: token,
        publicOrigin: value,
      }),
    ).rejects.toThrow(/publicOrigin/);
  });
});

describe("OAuth callback link back into the web app", () => {
  it.each([
    // A dev proxy (Vite) serves the app on the public origin.
    [false, proxyOrigin, `${proxyOrigin}/data-sources`],
    [true, proxyOrigin, `${proxyOrigin}/data-sources`],
    // The server serves the app itself, so the page links on its own origin.
    [true, undefined, "/data-sources"],
    // Desktop: the app is not in a browser, so there is nothing to link to.
    [false, undefined, undefined],
  ])("serves web %s behind %s → %s", (servesWeb, origin, expected) => {
    expect(localWebAppHref(servesWeb, origin)?.("/data-sources")).toBe(
      expected,
    );
  });
});

// Starting a server spawns the pinned local Convex backend, which CI's `check`
// job never provisions — every test that starts one is gated the same way.
const live = process.env.DASHFRAME_CONVEX_INTEGRATION === "1";

describe.runIf(live)("runtime reply addressing", () => {
  let dir: string;
  let project: Awaited<ReturnType<typeof openLocalProject>>;
  let server: DashframeServer | undefined;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "dashframe-public-origin-"));
    project = await openLocalProject({ dir, name: "Public origin" });
    const webRoot = path.join(dir, "web");
    await mkdir(path.join(webRoot, "assets"), { recursive: true });
    await writeFile(path.join(webRoot, "index.html"), "synthetic app shell");
    await writeFile(path.join(webRoot, "_headers"), "/*\n  X-Test: yes\n");
    await writeFile(path.join(webRoot, "assets/app-abc123.js"), "synthetic");
    server = await createDashframeServer({
      project,
      authToken: token,
      publicOrigin: proxyOrigin,
      web: { root: webRoot, origins: [] },
      // Every Origin the cases send must reach the handler, so the assertions
      // are about addressing rather than about the origin allowlist.
      corsOrigin: [proxyOrigin, otherOrigin, "null"],
    });
  }, 180_000);
  afterAll(async () => {
    await server?.stop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }, 30_000);

  // Each case sends an Origin that is NOT the configured public origin, so the
  // assertion fails if the server goes back to echoing the caller's Origin.
  it.each([
    ["a caller on another origin", { origin: otherOrigin }],
    ["a packaged renderer", { origin: "null" }],
    ["no Origin at all", {}],
  ])("serves the configured public origin to %s", async (_label, headers) => {
    const reply = await fetch(`${server!.url}/api/runtime`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, ...headers },
    });
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({
      mode: "local",
      status: "local-ready",
      config: { convexUrl: `${proxyOrigin}/api/convex` },
    });
  });

  it.each([
    ["/assets/app-abc123.js", "public, max-age=31536000, immutable"],
    ["/", "no-cache"],
    ["/api/nope", "no-store"],
  ])("sends %s with Cache-Control: %s", async (url, expected) => {
    const reply = await fetch(`${server!.url}${url}`);
    expect(reply.headers.get("Cache-Control")).toBe(expected);
  });

  it("links the OAuth callback page to the web app on the public origin", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const page = await fetch(
      `${server!.url}/api/connectors/oauth/callback?state=invalid&code=invalid`,
    );
    warn.mockRestore();
    expect(page.status).toBe(400);
    expect(await page.text()).toContain(
      `<a href="${proxyOrigin}/data-sources">`,
    );
  });
});
