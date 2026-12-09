import { CREDENTIAL_CLASS, FileMappingStore } from "@dashframe/server-core";
import {
  SecretRegistry,
  SecretVault,
  TestBackend,
} from "@wystack/secret-vault";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

// The runtime lock is checked before the backend is spawned, so the pinned
// binary CI never provisions is not needed to reach it.
vi.mock("../../../packages/convex-local/src/binary.ts", async (original) => ({
  ...(await original<object>()),
  verifyBackendBinary: vi.fn(async () =>
    path.join(os.tmpdir(), "dashframe-missing-convex-backend"),
  ),
}));

import { createDashframeServer } from "./app";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "dashframe-runtime-lock-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const vaultFor = (registry: SecretRegistry) =>
  new SecretVault(
    registry,
    new FileMappingStore(path.join(dir, "secret-mappings.json")),
  );

it("never provisions auth when another launch owns the project", async () => {
  const keychain = new TestBackend();
  const registry = new SecretRegistry();
  registry.register("test", keychain, { fallback: true });
  registry.setClassDefault(CREDENTIAL_CLASS.ServeToken, "test");
  registry.setClassDefault(CREDENTIAL_CLASS.ConnectorKey, "test");

  // The live owner: its serve token, a connector credential, and its marker.
  const owner = vaultFor(registry);
  const ownerRef = await owner.store("owner-token", {
    class: CREDENTIAL_CLASS.ServeToken,
  });
  await owner.store("connector-secret", {
    class: CREDENTIAL_CLASS.ConnectorKey,
  });
  await writeFile(path.join(dir, "serve-token.ref"), ownerRef);
  await mkdir(path.join(dir, ".convex"));
  await writeFile(
    path.join(dir, ".convex", "runtime.lock"),
    JSON.stringify({ ownerPid: process.pid }),
  );
  const snapshot = async () => ({
    mappings: await readFile(path.join(dir, "secret-mappings.json"), "utf8"),
    marker: await readFile(path.join(dir, "serve-token.ref"), "utf8"),
  });
  const before = await snapshot();

  // The losing launch composes its own vault over the same mapping file.
  const loser = vaultFor(registry);
  const provisionAuth = vi.fn(async () => ({
    authRef: await loser.store("loser-token", {
      class: CREDENTIAL_CLASS.ServeToken,
    }),
  }));
  await expect(
    createDashframeServer({
      project: { dir, workspaceId: "w", name: "n" },
      provisionAuth,
      vault: loser,
    }),
  ).rejects.toThrow(/already owned/);

  expect(provisionAuth).not.toHaveBeenCalled();
  expect(await snapshot()).toEqual(before);
  expect(
    await vaultFor(registry).withSecret(ownerRef, async (value) => value),
  ).toBe("owner-token");
});
