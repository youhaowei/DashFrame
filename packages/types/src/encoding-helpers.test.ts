/**
 * Unit tests for encoding-helpers module
 *
 * Tests cover:
 * - parseEncoding() - Parsing encoding strings into type and ID
 * - isEncodingValue() / validateVisualizationEncoding() - write-time validation
 */
import type { VisualizationEncoding } from "./visualizations";
import { describe, expect, it } from "vite-plus/test";
import {
  isEncodingValue,
  normalizeVisualizationEncoding,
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

    describe("valid field encodings", () => {
      it("should parse field encoding correctly", () => {
        const result = parseEncoding("field:abc-123-def");
        expect(result).toEqual({
          type: "field",
          id: "abc-123-def",
        });
      });
    });

    describe("valid metric encodings", () => {
      it("should parse metric encoding correctly", () => {
        const result = parseEncoding("metric:xyz-456-ghi");
        expect(result).toEqual({
          type: "metric",
          id: "xyz-456-ghi",
        });
      });
    });

    describe("invalid encodings", () => {
      it("should return undefined for legacy format (no prefix)", () => {
        const result = parseEncoding("sum(revenue)");
        expect(result).toBeUndefined();
      });
    });
  });

  // ==========================================================================
  // Write-time validation (GH #289)
  // ==========================================================================

  describe("isEncodingValue()", () => {
    const uuid = "550e8400-e29b-41d4-a716-446655440000";

    it("rejects a wrong-case PREFIX — parseEncoding matches it case-sensitively", () => {
      // `FIELD:<uuid>` would not parse as an ID reference at all; the reader
      // falls back to treating it as a raw column name. Admitting it at the
      // gate would persist a value the reader silently mis-resolves.
      expect(isEncodingValue(`FIELD:${uuid}`)).toBe(false);
      expect(isEncodingValue(`Metric:${uuid}`)).toBe(false);
      expect(isEncodingValue(`field:${uuid}_J1`)).toBe(false);
    });

    it("accepts an uppercase uuid BODY — the reader compares it exactly", () => {
      // The id is sliced out and compared to the stored field id, so an
      // uppercase id resolves fine when that is how it was stored. Rejecting
      // it would make the gate stricter than the reader.
      expect(isEncodingValue(`field:${uuid.toUpperCase()}`)).toBe(true);
      expect(isEncodingValue(`metric:${uuid.toUpperCase()}_j2`)).toBe(true);
    });

    it("accepts a repeat-join instance suffix — the axis picker emits it", () => {
      expect(isEncodingValue(`field:${uuid}_j1`)).toBe(true);
      expect(isEncodingValue(`field:${uuid}_j12`)).toBe(true);
    });

    it("rejects a _j0 suffix — instance 0 is the bare uuid", () => {
      expect(isEncodingValue(`field:${uuid}_j0`)).toBe(false);
    });

    it("rejects a non-string, which is exactly what crashed the renderer", () => {
      expect(isEncodingValue({ field: "region" })).toBe(false);
      expect(isEncodingValue(null)).toBe(false);
      expect(isEncodingValue(42)).toBe(false);
      expect(isEncodingValue(["field:" + uuid])).toBe(false);
    });

    it("rejects a prefixed non-uuid, a raw column name, and a SQL aggregate", () => {
      expect(isEncodingValue("field:abc")).toBe(false);
      expect(isEncodingValue("field:")).toBe(false);
      expect(isEncodingValue("region")).toBe(false);
      expect(isEncodingValue("sum(revenue)")).toBe(false);
      expect(isEncodingValue(`dimension:${uuid}`)).toBe(false);
    });
  });

  describe("validateVisualizationEncoding()", () => {
    const x = "550e8400-e29b-41d4-a716-446655440000";
    const y = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";

    it("accepts an absent encoding — encodings are built up incrementally", () => {
      expect(validateVisualizationEncoding(undefined)).toBeUndefined();
      expect(validateVisualizationEncoding({})).toBeUndefined();
    });

    it("rejects invalid or ambiguous series overrides", () => {
      for (const seriesOrder of ["A", null, ["A", 1], ["", ""]])
        expect(
          validateVisualizationEncoding({ color: `field:${x}`, seriesOrder }),
        ).toContain("seriesOrder");
      expect(validateVisualizationEncoding({ seriesOrder: ["A"] })).toContain(
        "seriesOrder",
      );
      const entry = { value: "A", color: "neutral" };
      for (const seriesColors of [
        [entry, entry],
        ...[
          "#fff",
          "#11223344",
          "#12fg00",
          "red",
          "rgb(1,2,3)",
          "#ff6600; background:url(x)",
          "SOLID-1",
        ].map((color) => [{ ...entry, color }]),
        [{ ...entry, color: "soft-9" }],
        { A: "solid-1" },
      ])
        expect(
          validateVisualizationEncoding({ color: `field:${x}`, seriesColors }),
        ).toContain("seriesColors");
    });

    it("stores a default appearance setting as absent and rejects unknown values", () => {
      const encoding = {
        valueLabels: "auto",
        legend: "hide",
        areaFill: "soft",
      };
      expect(validateVisualizationEncoding(encoding)).toBeUndefined();
      expect(
        normalizeVisualizationEncoding(encoding as VisualizationEncoding),
      ).toEqual({ legend: "hide" });
      for (const setting of [{ legend: "top" }, { areaFill: "auto" }])
        expect(validateVisualizationEncoding(setting)).toContain(
          Object.keys(setting)[0],
        );
    });

    it("omits a reset order without dropping empty-string categories", () => {
      const encoding: VisualizationEncoding = {
        color: `field:${x}`,
        seriesOrder: ["B", ""],
      };
      expect(validateVisualizationEncoding(encoding)).toBeUndefined();
      expect(normalizeVisualizationEncoding(encoding)).toEqual(encoding);
      const reset = { ...encoding, seriesOrder: [] };
      expect(validateVisualizationEncoding(reset)).toBeUndefined();
      expect(normalizeVisualizationEncoding(reset)).not.toHaveProperty(
        "seriesOrder",
      );
    });

    it("canonicalizes mixed-case hex while preserving category names and presets", () => {
      const encoding: VisualizationEncoding = {
        color: `field:${x}`,
        seriesColors: [
          { value: "A", color: "#FF6600" },
          { value: "B", color: "#ff6600" },
          { value: "C", color: "solid-1" },
        ],
      };
      expect(validateVisualizationEncoding(encoding)).toBeUndefined();
      expect(normalizeVisualizationEncoding(encoding).seriesColors).toEqual([
        { value: "A", color: "#ff6600" },
        { value: "B", color: "#ff6600" },
        { value: "C", color: "solid-1" },
      ]);
    });

    it("accepts a full encoding with types and transforms", () => {
      expect(
        validateVisualizationEncoding({
          x: `field:${x}`,
          y: `metric:${y}`,
          color: `field:${x}_j1`,
          seriesColors: [{ value: "A", color: "soft-1" }],
          xType: "temporal",
          xTransform: {
            type: "date",
            transform: { kind: "temporal", aggregation: "yearMonth" },
          },
          yTransform: {
            type: "date",
            transform: { kind: "categorical", groupBy: "monthName" },
          },
        }),
      ).toBeUndefined();
    });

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

    it("rejects a non-object encoding", () => {
      expect(validateVisualizationEncoding(null)).toContain(
        "must be an object",
      );
      expect(validateVisualizationEncoding("field:" + x)).toContain(
        "must be an object",
      );
      expect(validateVisualizationEncoding([])).toContain("must be an object");
    });

    it("rejects a bad axis type", () => {
      expect(
        validateVisualizationEncoding({
          x: `field:${x}`,
          xType: "categorical",
        }),
      ).toContain("encoding.xType");
      expect(
        validateVisualizationEncoding({ y: `field:${x}`, yType: 3 }),
      ).toContain("encoding.yType");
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
