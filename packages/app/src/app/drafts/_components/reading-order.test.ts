import { fieldIdToColumnAlias } from "@dashframe/engine";
import type { Insight } from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";
import { inReadingOrder, orderRows } from "./reading-order";

const DAY = "11111111-1111-4111-8111-111111111111";
const REGION = "22222222-2222-4222-8222-222222222222";

const INSIGHT: Insight = {
  id: "33333333-3333-4333-8333-333333333333",
  name: "Sales over time",
  source: { sourceType: "dataTable", sourceId: DAY },
  selectedFields: [DAY, REGION],
  metrics: [],
  createdAt: 0,
};

describe("inReadingOrder", () => {
  it("orders unsorted groups without changing which rows an insight shows", () => {
    expect(
      inReadingOrder({ ...INSIGHT, reporting: { pivotFields: [REGION] } })
        .sorts,
    ).toEqual([{ field: fieldIdToColumnAlias(DAY), direction: "asc" }]);

    const sorted = {
      ...INSIGHT,
      sorts: [{ field: REGION, direction: "desc" as const }],
    };
    expect(inReadingOrder(sorted)).toBe(sorted);
    // A chart's monthly rows can't follow an order meant for single days.
    expect(inReadingOrder(sorted, true).sorts).toHaveLength(2);
    const limited = { ...INSIGHT, reporting: { limit: 10 } };
    expect(inReadingOrder(limited)).toBe(limited);
  });
});

describe("orderRows", () => {
  it("orders rows that share the first key, with empty groups last", () => {
    expect(
      orderRows(
        [
          { day: 2, region: "East" },
          { day: 1, region: null },
          { day: 1, region: "West" },
          { day: 1, region: "East" },
        ],
        ["day", "region"],
      ).map(({ day, region }) => [day, region]),
    ).toEqual([
      [1, "East"],
      [1, "West"],
      [1, null],
      [2, "East"],
    ]);
    const ordered = (values: string[]) =>
      orderRows(
        values.map((value) => ({ value })),
        ["value"],
      ).map(({ value }) => value);
    expect(ordered(["April", "January", "March"])).toEqual([
      "January",
      "March",
      "April",
    ]);
    // Text that only happens to hold month names stays alphabetical.
    expect(ordered(["September", "P", "October"])).toEqual([
      "October",
      "P",
      "September",
    ]);
  });
});
