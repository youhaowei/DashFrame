import path from "node:path";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vite-plus/test";

import {
  createStaticWebSurface,
  parseHeadersFile,
  resolveStaticPath,
} from "./web-surface";

it("does not serve a real symlink target outside the bundle", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "dashframe-static-link-"));
  try {
    const root = path.join(fixture, "dist");
    await mkdir(root);
    await writeFile(path.join(root, "index.html"), "synthetic app shell");
    await writeFile(
      path.join(root, "_headers"),
      "/*\n  X-Content-Type-Options: nosniff\n",
    );
    await writeFile(path.join(fixture, "private.txt"), "outside bundle secret");
    await symlink(
      path.join(fixture, "private.txt"),
      path.join(root, "leak.txt"),
    );
    const serve = await createStaticWebSurface(root);
    const explicitShell = await serve(
      new Request("https://app.invalid/index.html"),
    );
    expect(explicitShell.headers.get("Cache-Control")).toBe("no-cache");
    const response = await serve(new Request("https://app.invalid/leak.txt"));
    expect(await response.text()).toBe("synthetic app shell");
  } finally {
    await rm(fixture, { recursive: true });
  }
});

describe("parsing the build's _headers file", () => {
  const source = [
    "/*",
    "  Content-Security-Policy: default-src 'self'; script-src 'self' blob:",
    "  X-Frame-Options: DENY",
    "  Cross-Origin-Embedder-Policy: require-corp",
    "",
  ].join("\n");

  it("returns the catch-all block's headers in order", () => {
    expect(parseHeadersFile(source)).toEqual([
      [
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self' blob:",
      ],
      ["X-Frame-Options", "DENY"],
      ["Cross-Origin-Embedder-Policy", "require-corp"],
    ]);
  });
});

describe("resolving a request path inside the build directory", () => {
  const root = "/srv/dist";

  it("does not let a sibling directory sharing the root's prefix escape", () => {
    // `/srv/dist-secrets` starts with `/srv/dist` as a string but is a
    // different directory; only a separator-aware check catches this.
    expect(resolveStaticPath(root, "/../dist-secrets/key.txt")).toBeUndefined();
  });
});
