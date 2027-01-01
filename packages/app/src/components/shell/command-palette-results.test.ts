import { describe, expect, it } from "vite-plus/test";

import {
  buildPaletteResults,
  type PaletteSources,
} from "./command-palette-results";

type Report = NonNullable<PaletteSources["reports"]>[number];
type Table = NonNullable<PaletteSources["dataTables"]>[number];
type Draft = NonNullable<PaletteSources["drafts"]>[number];

function report(
  id: string,
  name: string,
  chartIds: string[],
  updatedAt = 1,
): Report {
  return {
    id,
    name,
    createdAt: 0,
    updatedAt,
    items: chartIds.map((chartId, index) => ({
      id: `${id}-item-${index}`,
      type: "visualization" as const,
      visualizationId: chartId,
      x: 0,
      y: 0,
      width: 6,
      height: 6,
    })),
  } as Report;
}

function table(id: string, name: string, metricNames: string[] = []): Table {
  return {
    id,
    name,
    dataSourceId: "local",
    createdAt: 0,
    metrics: metricNames.map((metricName, index) => ({
      id: `${id}-metric-${index}`,
      name: metricName,
      tableId: id,
      aggregation: "sum",
    })),
  } as Table;
}

function draft(draftId: string, title: string, updatedAt: string): Draft {
  return {
    draftId,
    title,
    createdAt: updatedAt,
    updatedAt,
    commandCount: 2,
    kinds: {},
    paths: [],
    createdBy: "user",
  } as Draft;
}

const sources: PaletteSources = {
  reports: [report("weekly", "Weekly sales", ["by-category"], 5)],
  charts: [
    { id: "by-category", name: "Sum of Sales by Category", createdAt: 0 },
    { id: "loose", name: "Sales on no dashboard", createdAt: 0 },
  ],
  dataSources: [{ id: "local", name: "Local Files", createdAt: 0 }],
  dataTables: [table("sales", "sales_data", ["Total sales"])],
  drafts: [draft("d1", "Rename sales_data", "2026-09-01T00:00:00.000Z")],
};

describe("buildPaletteResults", () => {
  it("counts only a report's live charts, and leaves the count out when charts are unknown", () => {
    const withOrphan = report("r", "Mixed", [
      "by-category",
      "deleted",
      "by-category",
    ]);
    const detail = (charts: PaletteSources["charts"]) =>
      buildPaletteResults({ reports: [withOrphan], charts }, "").find(
        (group) => group.id === "reports",
      )!.items[0]!.detail;
    expect(detail(sources.charts)).toBe("1 chart");
    expect(detail(undefined)).toBeUndefined();
  });
});
