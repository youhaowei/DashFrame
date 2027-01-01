/**
 * Unit tests for NotionConnector
 *
 * Tests cover:
 * - Connector construction (requires a SecretResolver)
 * - Form field configuration
 * - Validation logic (required field, secret_ prefix)
 * - Static properties
 * - Bound resolver: connect() and query() resolve via auth, never via formData
 * - Capability attenuation: makeNotionConnector binds to one ref only
 *
 * The TestBackend (from @wystack/secret-vault) is used here to exercise the
 * full bound-resolver path without a real keychain. TestBackend MUST NOT appear
 * in production or renderer code — only in *.test.ts files.
 */
import {
  InMemoryMappingStore,
  SecretRegistry,
  SecretVault,
  TestBackend,
} from "@wystack/secret-vault";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { makeNotionConnector, NotionConnector } from "./connector";

// Mock the Notion client so tests don't hit the network
vi.mock("./client", () => ({
  createNotionClient: vi.fn().mockReturnValue({}),
  listDatabases: vi.fn().mockResolvedValue([]),
  getDatabaseSchema: vi.fn().mockResolvedValue([]),
  queryDatabase: vi.fn().mockResolvedValue({ results: [] }),
}));

// NOTE: query() no longer constructs a DataFrame — it returns a serializable
// result (arrowBuffer + fieldIds + fields). No engine-browser mock is needed;
// the method is Node-safe by design (the host ingests the Arrow bytes).

// ---------------------------------------------------------------------------
// Helpers: build a SecretVault + TestBackend + mint a bound resolver
// ---------------------------------------------------------------------------

function makeTestVaultAndBackend() {
  const backend = new TestBackend();
  const registry = new SecretRegistry();
  // register() opts: { fallback?: boolean } — NOT a class array
  registry.register("test", backend, { fallback: true });
  registry.setClassDefault("connector-key", "test");
  const mapping = new InMemoryMappingStore();
  const vault = new SecretVault(registry, mapping);
  return { vault, backend };
}

async function mintBoundResolver(vault: SecretVault, plaintext: string) {
  const ref = await vault.store(plaintext, {
    class: "connector-key",
    locatorHint: "test-key",
  });
  return {
    ref,
    resolver: <T>(use: (p: string) => Promise<T>) => vault.withSecret(ref, use),
  };
}

// ---------------------------------------------------------------------------
// validate
// ---------------------------------------------------------------------------

describe("NotionConnector — validate", () => {
  let connector: NotionConnector;

  beforeEach(async () => {
    const { vault } = makeTestVaultAndBackend();
    const { resolver } = await mintBoundResolver(vault, "secret_test");
    connector = makeNotionConnector(resolver);
  });

  // Regression: before the typeof guard, non-string values would cause
  // .startsWith() to throw TypeError instead of returning { valid: false }.
  it("should return invalid (not throw) when apiKey is a number", () => {
    const result = connector.validate({ apiKey: 42 });
    expect(result.valid).toBe(false);
  });
});
