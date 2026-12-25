import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  backendTarget,
  provisionBackendBinary,
  verifyBackendBinary,
} from "./binary.js";

describe("pinned backend platform selection", () => {
  it.each([
    ["darwin", "arm64", "aarch64-apple-darwin", "convex-local-backend"],
    ["linux", "x64", "x86_64-unknown-linux-gnu", "convex-local-backend"],
    ["win32", "x64", "x86_64-pc-windows-msvc", "convex-local-backend.exe"],
  ])(
    "selects %s %s without executing a binary",
    (platform, arch, triple, executable) => {
      expect(backendTarget(platform, arch)).toMatchObject({
        triple,
        executable,
      });
    },
  );

  it("rejects an architecture without a pinned official artifact", () => {
    expect(() => backendTarget("win32", "arm64")).toThrow(
      "No pinned Convex backend",
    );
  });

  it("rejects changed executable bytes before process creation", async () => {
    const directory = await mkdtemp(
      path.join(tmpdir(), "dashframe-convex-integrity-"),
    );
    const file = path.join(directory, "backend");
    try {
      await writeFile(file, "not the pinned backend", { mode: 0o700 });
      await expect(
        verifyBackendBinary(file, backendTarget("linux", "x64")),
      ).rejects.toThrow("checksum");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("continues a download that a lost connection cut short", async () => {
    const directory = await mkdtemp(
      path.join(tmpdir(), "dashframe-convex-download-"),
    );
    const content = "archive bytes";
    const requested: (string | null)[] = [];
    const cutShort = (async (_url: string, init: RequestInit) => {
      const range = new Headers(init.headers).get("range");
      requested.push(range);
      const from = Number(range?.slice(6, -1) ?? 0);
      const rest = content.slice(from);
      return new Response(range ? rest : rest.slice(0, 7), {
        status: range ? 206 : 200,
        headers: { "content-length": String(rest.length) },
      });
    }) as typeof fetch;
    try {
      const digest = createHash("sha256").update(content).digest("hex");
      // The license comes next, so the archive's digest matched.
      await expect(
        provisionBackendBinary(
          path.join(directory, "backend"),
          { ...backendTarget("linux", "x64"), archiveSha256: digest },
          { fetch: cutShort },
        ),
      ).rejects.toThrow("LICENSE.md does not match");
      expect(requested.slice(0, 2)).toEqual([null, "bytes=7-"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
