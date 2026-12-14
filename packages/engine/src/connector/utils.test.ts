import { describe, expect, it } from "bun:test";

import { inferStringColumnType, parsePrimitiveValueByType } from "./utils";

describe("parsePrimitiveValueByType", () => {
  it("parses numeric date values as Unix timestamps", () => {
    expect(parsePrimitiveValueByType(1_700_000_000, "date")).toEqual(
      new Date(1_700_000_000_000),
    );
    expect(parsePrimitiveValueByType(1_700_000_000_000, "date")).toEqual(
      new Date(1_700_000_000_000),
    );
  });

  it("returns null for invalid date strings", () => {
    expect(parsePrimitiveValueByType("not-a-date", "date")).toBeNull();
  });
});

it("requires a complete calendar date before inferring a date", () => {
  for (const value of [
    "gpt-6.3-astra",
    "claude-opus-5-5",
    "v1.2.3",
    "1.2.3",
    "2026-02-29",
    "2026-04-31",
    "02/29/2026 14:30:00",
    "Mon, 30 Feb 2026 14:30:00 GMT",
    "2026-12-07junk",
  ])
    expect(inferStringColumnType(value)).toBe("string");
  expect(inferStringColumnType("2026")).toBe("number");
  for (const value of [
    "2026-12-07",
    "2024-02-29T12:03:04.000Z",
    "2026-12-07T11:00:00+08:00",
    "12/07/2026",
    "12/07/2026 14:30:00",
    "2026-12-07 14:30:00+00",
    "Mon, 07 Dec 2026 14:30:00 GMT",
  ])
    expect(inferStringColumnType(value)).toBe("date");
});
