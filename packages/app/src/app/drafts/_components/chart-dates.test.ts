import type { DateTransform, Insight, Visualization } from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";
import { chartDateGroups, groupedPresentation } from "./chart-dates";

const DAY = "11111111-1111-4111-8111-111111111111";
const REGION = "22222222-2222-4222-8222-222222222222";
const SALES = "44444444-4444-4444-8444-444444444444";
const INSIGHT: Insight = {
  id: "33333333-3333-4333-8333-333333333333",
  name: "Sales over time",
  source: { sourceType: "dataTable", sourceId: DAY },
  selectedFields: [DAY, REGION],
  metrics: [{ id: SALES, name: "Sales", sourceTable: DAY, aggregation: "sum" }],
  createdAt: 0,
};
const MONTH = { kind: "temporal", aggregation: "yearMonth" } as const;

const chart = (
  encoding: Visualization["encoding"],
  insightId = INSIGHT.id,
): Visualization => ({
  id: SALES,
  name: "Chart",
  insightId,
  visualizationType: "line",
  encoding,
  spec: {},
  createdAt: 0,
});
const daily = chart({ x: `field:${DAY}`, y: `metric:${SALES}` });
const monthly = chart({
  ...daily.encoding,
  xTransform: { type: "date", transform: MONTH },
});
const byRegion = chart({ x: `field:${REGION}`, y: `metric:${SALES}` });

describe("chartDateGroups", () => {
  it("follows the charts only where they agree on a date", () => {
    expect(chartDateGroups(INSIGHT, [monthly, byRegion])).toEqual({
      [DAY]: MONTH,
    });
    for (const charts of [
      [monthly, daily],
      [daily, monthly],
      [chart(monthly.encoding, REGION)],
    ])
      expect(chartDateGroups(INSIGHT, charts)).toEqual({});
  });

  it("keeps the insight's other groups, and leaves a list without metrics alone", () => {
    expect(groupedPresentation(INSIGHT, { [DAY]: MONTH })).toEqual({
      dimensions: [DAY, REGION],
      transforms: { [DAY]: MONTH },
    });
    expect(
      groupedPresentation({ ...INSIGHT, metrics: [] }, { [DAY]: MONTH }),
    ).toBeUndefined();
  });

  it("never splits the insight's own periods", () => {
    const group = (grain: "month" | "quarter" | "week", by: DateTransform) =>
      groupedPresentation(
        { ...INSIGHT, reporting: { dateGrains: { [DAY]: grain } } },
        { [DAY]: by },
      );
    const YEAR = { kind: "temporal", aggregation: "year" } as const;
    expect(group("quarter", MONTH)).toBeUndefined();
    expect(group("week", YEAR)).toBeUndefined();
    expect(group("month", YEAR)).toBeDefined();
  });
});
