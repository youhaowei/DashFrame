import { fieldIdToColumnAlias } from "@dashframe/engine";
import type { Insight } from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";
import { inReadingOrder } from "./reading-order";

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
    const limited = { ...INSIGHT, reporting: { limit: 10 } };
    expect(inReadingOrder(limited)).toBe(limited);
  });
});
