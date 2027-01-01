/**
 * Unit tests for JSON Flattening Utilities
 *
 * Tests cover:
 * - Deep nesting with dot-notation keys
 * - Array handling with numeric indices
 * - Edge cases (empty objects, arrays, null values)
 * - flattenObjectArray with inconsistent keys
 * - extractKeys function
 */
import { describe, expect, it } from "vite-plus/test";
import { flattenObject, flattenObjectArray, type JsonValue } from "./flatten";

describe("flattenObject", () => {
  describe("primitive values", () => {
    it("should handle primitive at root level", () => {
      expect(flattenObject("hello" as unknown as JsonValue)).toEqual({
        value: "hello",
      });
      expect(flattenObject(42 as unknown as JsonValue)).toEqual({ value: 42 });
      expect(flattenObject(true as unknown as JsonValue)).toEqual({
        value: true,
      });
      expect(flattenObject(null as unknown as JsonValue)).toEqual({
        value: null,
      });
    });
  });
});

describe("flattenObjectArray", () => {
  describe("consistent keys across objects", () => {
    it("should fill missing keys with null", () => {
      const input = [
        { user: { name: "Alice" } },
        { user: { name: "Bob", age: 30 } },
      ];
      const result = flattenObjectArray(input);
      expect(result).toEqual([
        { "user.age": null, "user.name": "Alice" },
        { "user.age": 30, "user.name": "Bob" },
      ]);
    });
  });
});
