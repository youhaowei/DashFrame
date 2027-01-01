import { describe, expect, it } from "vite-plus/test";
import { defineToolHandler, Type, validateToolArgs } from "./tool.js";

// ---------------------------------------------------------------------------
// Shared schema used across tests
// ---------------------------------------------------------------------------

const QuerySchema = Type.Object({
  tableId: Type.String(),
  limit: Type.Number({ minimum: 1, maximum: 1000 }),
});

// ---------------------------------------------------------------------------
// validateToolArgs — the TypeBox boundary check for test/integration use
// ---------------------------------------------------------------------------

describe("validateToolArgs — coercion mirrors pi's Convert-then-Check", () => {
  // Pi's prepareToolCall runs Value.Convert THEN Check. Models routinely emit
  // numbers as strings (`"10"`), so a tool pre-validated here must coerce
  // identically to the live agent loop — otherwise the seam diverges from pi.
  it('coerces a string limit to a number (model emits "10")', () => {
    const result = validateToolArgs(QuerySchema, {
      tableId: "orders",
      limit: "10", // model-emitted string
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      // Coerced to the schema type — not left as a string.
      expect(result.value.limit).toBe(10);
      expect(typeof result.value.limit).toBe("number");
    }
  });
});

// ---------------------------------------------------------------------------
// AgentTool shape — metadata is preserved
// ---------------------------------------------------------------------------

describe("defineToolHandler — AgentTool shape", () => {
  it("forwards executionMode so mutating tools can serialise against the batch", () => {
    const mutating = defineToolHandler({
      name: "apply_command",
      description: "Mutates the report",
      label: "Apply Command",
      executionMode: "sequential",
      parameters: Type.Object({ command: Type.String() }),
      async execute(_id, _params) {
        return { content: [], details: null };
      },
    });

    expect(mutating.executionMode).toBe("sequential");
  });
});
