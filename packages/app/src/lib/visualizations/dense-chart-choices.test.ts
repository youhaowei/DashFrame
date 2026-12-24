import type { ChartDensity } from "@dashframe/engine";
import type { VisualizationEncoding } from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";
import {
  denseChartChoices,
  groupAxis,
  restyleChart,
} from "./dense-chart-choices";

const FIELD = "field:11111111-1111-4111-8111-111111111111";
const METRIC = "metric:22222222-2222-4222-8222-222222222222";
const bars: ChartDensity = {
  mark: "bar",
  count: 6672,
  limit: 100,
  tooDense: true,
  x: "date",
  y: "number",
  dates: {
    from: "2024-01-01",
    to: "2024-10-04",
    counts: { day: 278, week: 40, month: 10, year: 1 },
  },
};
const labels = (
  visualizationType: "barY" | "barX" | "dot",
  encoding: VisualizationEncoding,
  density: ChartDensity,
) =>
  denseChartChoices({ visualizationType, encoding }, density).map(
    ({ label }) => label,
  );

describe("denseChartChoices", () => {
  it("offers only the groupings that fit, then a line", () => {
    expect(labels("barY", { x: FIELD, y: METRIC }, bars)).toEqual([
      "Group by week",
      "Group by month",
      "Show as daily line",
    ]);
  });

  it("groups the category axis of horizontal bars", () => {
    const chart = {
      visualizationType: "barX" as const,
      encoding: { x: METRIC, y: FIELD },
    };
    const [week] = denseChartChoices(chart, {
      ...bars,
      x: "number",
      y: "date",
    });
    expect(restyleChart(chart, week!.restyle).encoding).toEqual({
      ...chart.encoding,
      yTransform: {
        type: "date",
        transform: { kind: "temporal", aggregation: "yearWeek" },
      },
    });
  });

  it("does not group raw values, or a date that is also the color", () => {
    expect(labels("barY", { x: FIELD, y: FIELD }, bars)).toEqual([
      "Show as line",
    ]);
    expect(labels("barY", { x: FIELD, y: METRIC, color: FIELD }, bars)).toEqual(
      ["Show as line"],
    );
  });

  it("never groups a saved axis the viewer has swapped for a date", () => {
    const saved = {
      x: "field:33333333-3333-4333-8333-333333333333",
      y: METRIC,
    } as const;
    const shown = {
      visualizationType: "barY" as const,
      encoding: { x: FIELD, y: METRIC } as const,
    };
    expect(
      denseChartChoices(shown, bars, saved).map(({ label }) => label),
    ).toEqual(["Show as line"]);
    const [week] = denseChartChoices(shown, bars);
    expect(groupAxis(saved, week!.restyle.grouping)).toEqual(saved);
  });

  it("bins a scatter only when both axes are numbers", () => {
    const points: ChartDensity = {
      ...bars,
      mark: "point",
      x: "number",
      dates: undefined,
    };
    expect(labels("dot", {}, points)).toEqual([
      "Show as hexbin",
      "Show as heatmap",
    ]);
    expect(labels("dot", {}, { ...points, x: "date" })).toEqual([]);
  });
});
