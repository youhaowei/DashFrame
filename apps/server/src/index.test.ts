import type { LocalProjectHandle } from "@dashframe/server-core";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  assertAccessRootOutsideProject,
  assertBindIsSafe,
  createStandaloneSecretServices,
  parseArgs,
  shutdownStandaloneResources,
} from "./index";

describe("dashframe serve CLI", () => {
  describe("standalone shutdown", () => {
    function resources(close: LocalProjectHandle["close"]) {
      return {
        project: { close },
        server: { stop: vi.fn() },
        engine: { dispose: vi.fn().mockResolvedValue(undefined) },
      };
    }

    it("exits nonzero when Convex shutdown fails", async () => {
      const exit = vi.fn();
      const error = new Error("Convex stop failed");
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        await shutdownStandaloneResources(
          {
            ...resources(vi.fn().mockResolvedValue(undefined)),
            server: { stop: vi.fn().mockRejectedValue(error) },
          },
          exit,
        );
      } finally {
        consoleError.mockRestore();
      }
      expect(exit).toHaveBeenCalledWith(1);
    });
  });

  describe("parseArgs", () => {
    it("should reject --insecure as an unknown argument", () => {
      expect(() => parseArgs(["--insecure"])).toThrow(
        /Unknown argument "--insecure"/,
      );
    });
  });

  describe("assertBindIsSafe", () => {
    // Regression for #243: the gate used to classify loopback with
    // `hostname.startsWith("127.")`, a string prefix test on a *hostname*.
    it.each([
      // The bypass. It passes the old prefix test while resolving wherever
      // its owner points it, so it silently waived the token requirement on a
      // network-reachable bind.
      "127.0.0.1.evil.example",
      // Not a dotted-quad literal, and not attacker-controlled — a genuine
      // loopback shorthand that getaddrinfo widens to 127.0.0.1. The gate
      // fails closed on spellings it cannot parse rather than guessing, so
      // this one is over-strict by design, not a bypass.
      "127.1",
    ])("should reject the non-loopback host %s without a token", (hostname) => {
      expect(() => assertBindIsSafe({ hostname })).toThrow(
        /without an authentication token/,
      );
    });

    it("should still allow real 127.0.0.0/8 literals without a token", () => {
      // The fix must not narrow loopback to 127.0.0.1 — local dev and Electron
      // bind elsewhere in the block.
      for (const hostname of ["127.0.0.1", "127.0.0.53", "127.1.2.3"]) {
        expect(() => assertBindIsSafe({ hostname })).not.toThrow();
      }
      expect(() => assertBindIsSafe({ hostname: "localhost" })).not.toThrow();
      expect(() => assertBindIsSafe({ hostname: "::1" })).not.toThrow();
      expect(() => assertBindIsSafe({})).not.toThrow();
    });

    it("should reject a stray insecure key rather than honour it", () => {
      expect(() =>
        assertBindIsSafe({ hostname: "0.0.0.0", insecure: true } as never),
      ).toThrow(/without an authentication token/);
    });
  });

  describe("standalone secret composition", () => {
    it.runIf(process.platform === "darwin" || process.platform === "win32")(
      "refuses a case-different spelling of the project directory",
      async () => {
        // APFS and NTFS are case-insensitive by default, so `/Project/data` and
        // `/project/data` are the same directory. A byte-wise compare waves the
        // second spelling through.
        const root = await fs.mkdtemp(path.join(os.tmpdir(), "server-case-"));
        try {
          const project = path.join(root, "Project");
          await fs.mkdir(project);
          expect(() =>
            assertAccessRootOutsideProject(
              project,
              path.join(root, "project", "data"),
            ),
          ).toThrow(/inside the project directory/);
        } finally {
          await fs.rm(root, { recursive: true, force: true });
        }
      },
    );

    it("resolves existing symlink ancestors before enforcing separation", async () => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), "server-data-separation-"),
      );
      try {
        const project = path.join(root, "project");
        const dataLink = path.join(root, "data-link");
        await fs.mkdir(project);
        await fs.symlink(project, dataLink);
        expect(() => assertAccessRootOutsideProject(project, dataLink)).toThrow(
          /inside the project directory/,
        );
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    });

    // End-to-end through the real ApiAccessCredentials + SecretVault +
    // encrypted-file backend. The unit suites prove each layer in isolation;
    // this proves the composed stack actually issues a usable credential and
    // that a revoked one stops authenticating — the behavior an operator
    // cares about, and the one a wiring mistake breaks without failing any
    // single-layer test.
    it("issues, authenticates, and revokes a credential through the composed stack", async () => {
      const dataDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "server-composition-lifecycle-"),
      );
      try {
        const { accessCredentials } = await createStandaloneSecretServices(
          dataDir,
          { DASHFRAME_SECRET_KEY: Buffer.alloc(32, 11).toString("base64") },
        );
        const credentials = accessCredentials!;

        const issued = await credentials.issue("ci-runner");
        expect(issued.credential.name).toBe("ci-runner");
        expect(await credentials.authenticate(issued.token)).toBe(
          issued.credential.id,
        );
        expect((await credentials.list()).map((record) => record.id)).toContain(
          issued.credential.id,
        );

        // The issued token must never rest on disk in the clear — the whole
        // point of routing `serve-token` through the encrypted backend.
        const blobDir = path.join(dataDir, "access-credentials", "blobs");
        for (const entry of await fs.readdir(blobDir)) {
          const blob = await fs.readFile(path.join(blobDir, entry));
          expect(blob.includes(Buffer.from(issued.token, "utf8"))).toBe(false);
        }

        expect(await credentials.revoke(issued.credential.id)).toBe(true);
        expect(await credentials.authenticate(issued.token)).toBeNull();
      } finally {
        await fs.rm(dataDir, { recursive: true, force: true });
      }
    });
  });
});
