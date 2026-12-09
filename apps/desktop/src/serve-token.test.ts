import { CREDENTIAL_CLASS, FileMappingStore } from "@dashframe/server-core";
import {
  SecretRegistry,
  SecretVault,
  TestBackend,
} from "@wystack/secret-vault";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { provisionServeToken, SERVE_TOKEN_REF_FILE } from "./serve-token.js";

describe("serve token provisioning", () => {
  let projectDir: string;
  let markerPath: string;
  // One backend shared across launches stands in for the OS keychain; each
  // launch composes its own vault over the project's mapping file, as main does.
  let keychain: TestBackend;

  const launchVault = () => {
    const registry = new SecretRegistry();
    registry.register("test", keychain, { fallback: true });
    registry.setClassDefault(CREDENTIAL_CLASS.ServeToken, "test");
    registry.setClassDefault(CREDENTIAL_CLASS.ConnectorKey, "test");
    return new SecretVault(
      registry,
      new FileMappingStore(path.join(projectDir, "secret-mappings.json")),
    );
  };
  const reveal = (vault: SecretVault, ref: Parameters<SecretVault["has"]>[0]) =>
    vault.withSecret(ref, async (value) => value);

  beforeEach(async () => {
    projectDir = await fs.mkdtemp(path.join(os.tmpdir(), "serve-token-"));
    markerPath = path.join(projectDir, SERVE_TOKEN_REF_FILE);
    keychain = new TestBackend();
  });

  afterEach(async () => {
    await fs.rm(projectDir, { recursive: true, force: true });
  });

  it("rotates out the previous launch's entry and keeps other credentials", async () => {
    const first = launchVault();
    const previous = await provisionServeToken(
      first,
      projectDir,
      "previous-token",
    );
    const connectorRef = await first.store("connector-secret", {
      class: CREDENTIAL_CLASS.ConnectorKey,
    });

    const nextVault = launchVault();
    const next = await provisionServeToken(nextVault, projectDir, "next-token");

    expect(next.authRef).toBeDefined();
    expect(await fs.readFile(markerPath, "utf8")).toBe(next.authRef);
    // A fresh vault reads the mapping file as the server's auth gate would.
    const reader = launchVault();
    expect(await reader.has(previous.authRef!)).toBe(false);
    expect(await reveal(reader, next.authRef!)).toBe("next-token");
    expect(await reveal(reader, connectorRef)).toBe("connector-secret");
  });

  it("falls back to an in-memory token and clears the previous entry and marker", async () => {
    const previous = await provisionServeToken(
      launchVault(),
      projectDir,
      "previous-token",
    );
    const vault = launchVault();
    const unavailable: Pick<SecretVault, "store" | "delete"> = {
      store: async () => {
        throw new Error("keychain unavailable");
      },
      delete: (ref) => vault.delete(ref),
    };

    expect(
      await provisionServeToken(unavailable, projectDir, "memory-token"),
    ).toEqual({ authToken: "memory-token" });
    expect(await launchVault().has(previous.authRef!)).toBe(false);
    await expect(fs.access(markerPath)).rejects.toThrow();
  });
});
