/**
 * Unit tests for encoding-helpers module
 *
 * Tests cover:
 * - parseEncoding() - Parsing encoding strings into type and ID
 * - isEncodingValue() / validateVisualizationEncoding() - write-time validation
 */
import { describe, expect, it } from "vite-plus/test";
import {
  isEncodingValue,
  parseEncoding,
  validateVisualizationEncoding,
} from "./encoding-helpers";

describe("encoding-helpers", () => {
  describe("parseEncoding()", () => {
    // `encoding` is stored as opaque jsonb, so a row written before the write
    // gate existed can hand any shape to a reader. parseEncoding sits under
    // every one of them, so screening the type here is what keeps a malformed
    // stored row from throwing in render code that no error boundary covers.
    it("returns undefined for a non-string, rather than throwing", () => {
      for (const bad of [{ field: "region" }, 42, true, ["field:a"], null]) {
        expect(parseEncoding(bad as never)).toBeUndefined();
      }
    });
  });

  // ==========================================================================
  // Write-time validation (GH #289)
  // ==========================================================================

  describe("isEncodingValue()", () => {
    const uuid = "550e8400-e29b-41d4-a716-446655440000";

    it("accepts a repeat-join instance suffix — the axis picker emits it", () => {
      expect(isEncodingValue(`field:${uuid}_j1`)).toBe(true);
      expect(isEncodingValue(`field:${uuid}_j12`)).toBe(true);
    });
  });

  describe("validateVisualizationEncoding()", () => {
    const x = "550e8400-e29b-41d4-a716-446655440000";
    const y = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";

    it("rejects the documented-looking guess and names the channel + format", () => {
      const problem = validateVisualizationEncoding({ x: { field: "region" } });
      expect(problem).toContain("encoding.x");
      expect(problem).toContain("must be a string");
      expect(problem).toContain("field:<uuid>");
      expect(problem).toContain('{"field":"region"}');
    });

    // The axis picker offers raw data-frame columns while analysis is
    // unavailable, and offers an unmatched analyzed column under its own name;
    // `resolveToSql` resolves both. Rejecting these would break the picker's
    // own writes and duplicating any older chart that stored one.
    it("accepts a bare column name — a form the axis picker still writes", () => {
      expect(validateVisualizationEncoding({ x: "region" })).toBeUndefined();
      expect(
        validateVisualizationEncoding({ x: "region", y: "sum(amount)" }),
      ).toBeUndefined();
    });

    it("accepts an empty channel value — that is how the picker clears one", () => {
      // Clearing the optional Color/Size picker saves `""`; `resolveToSql`
      // reads it as "channel not set".
      expect(validateVisualizationEncoding({ color: "" })).toBeUndefined();
      expect(validateVisualizationEncoding({ size: "" })).toBeUndefined();
      expect(
        validateVisualizationEncoding({ x: `field:${x}`, color: "" }),
      ).toBeUndefined();
    });

    it("rejects a value that claims to be an ID reference but carries no uuid", () => {
      for (const bad of [
        "field:",
        "field:abc",
        `metric:${x}-nope`,
        // Wrong case: the reader's prefix match is case-sensitive, so this
        // would be silently mis-read as a raw column name rather than an id.
        `FIELD:${x}`,
      ]) {
        expect(validateVisualizationEncoding({ x: bad })).toContain(
          "looks like an ID reference but is malformed",
        );
      }
    });

    // `applyTransform` reads transform.transform.kind — a half-built transform
    // throws at render exactly like a non-string channel value.
    it("rejects a half-built date transform", () => {
      const cases: unknown[] = [
        { type: "date" },
        { type: "date", transform: {} },
        { type: "date", transform: { kind: "temporal" } },
        { type: "date", transform: { kind: "temporal", aggregation: "daily" } },
        { type: "date", transform: { kind: "categorical" } },
        { type: "date", transform: { kind: "categorical", groupBy: "week" } },
        { type: "date", transform: { kind: "weird", aggregation: "year" } },
        { transform: { kind: "temporal", aggregation: "year" } },
        "yearMonth",
        null,
      ];
      for (const bad of cases) {
        expect(
          validateVisualizationEncoding({ x: `field:${x}`, xTransform: bad }),
        ).toContain("encoding.xTransform");
        expect(
          validateVisualizationEncoding({ y: `field:${y}`, yTransform: bad }),
        ).toContain("encoding.yTransform");
      }
    });
  });
});
