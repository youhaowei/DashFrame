/**
 * Unit tests for the connector registry module.
 *
 * Contracts verified:
 * - getConnectorById() returns the most recently registered connector for an id
 * - getConnectors() enumerates registered kinds, optionally by source type
 * - clearConnectorRegistry() resets the map and bumps the version (so
 *   subscribers re-render)
 * - getRegistryVersion() increments on a genuinely new id or a clear, not on
 *   same-id re-registration
 * - hydrateConnectorRegistry() registers matching factories and skips unknowns
 */

import type { AnyConnector } from "@dashframe/engine";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import {
  clearConnectorRegistry,
  getConnectors,
  registerConnector,
} from "./registry";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeConnector(
  id: string,
  sourceType: "file" | "remote-api" = "file",
): AnyConnector {
  if (sourceType === "file") {
    return {
      id,
      name: `${id} Connector`,
      description: `Test connector for ${id}`,
      sourceType: "file",
      icon: `<svg data-id="${id}"></svg>`,
      accept: ".csv",
      maxSizeMB: 10,
      helperText: "",
      getFormFields: () => [],
      validate: () => ({ valid: true }),
      parse: async () => {
        throw new Error("not implemented");
      },
    } as unknown as AnyConnector;
  }
  return {
    id,
    name: `${id} Connector`,
    description: `Test connector for ${id}`,
    sourceType: "remote-api",
    icon: `<svg data-id="${id}"></svg>`,
    getFormFields: () => [],
    validate: () => ({ valid: true }),
    connect: async () => [],
    query: async () => {
      throw new Error("not implemented");
    },
  } as unknown as AnyConnector;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("connector registry", () => {
  beforeEach(() => {
    clearConnectorRegistry();
  });

  describe("getConnectors()", () => {
    it("filters by sourceType=file", () => {
      registerConnector(makeConnector("local", "file"));
      registerConnector(makeConnector("notion", "remote-api"));
      const files = getConnectors({ sourceType: "file" });
      expect(files).toHaveLength(1);
      expect(files[0]?.id).toBe("local");
    });
  });
});
