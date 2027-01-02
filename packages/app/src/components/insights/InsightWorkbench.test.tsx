import { describe, expect, it } from "vite-plus/test";
import type { DataTable, Insight, UUID } from "@dashframe/types";

import { buildInsightModelMetadata } from "./InsightWorkbench";

describe("buildInsightModelMetadata", () => {
  it("keeps unselected declared dimensions in the workbench switcher catalog", () => {
    const tableId = "10000000-0000-4000-8000-000000000010" as UUID;
    const dateId = "10000000-0000-4000-8000-000000000011" as UUID;
    const channelId = "10000000-0000-4000-8000-000000000012" as UUID;
    const countryId = "10000000-0000-4000-8000-000000000013" as UUID;
    const table = {
      id: tableId,
      name: "Orders",
      dataFrameId: "orders-frame",
      fields: [
        { id: dateId, tableId, name: "Date", type: "date" },
        { id: channelId, tableId, name: "Channel", type: "string" },
        { id: countryId, tableId, name: "Country", type: "string" },
      ],
    } as DataTable;
    const report = {
      id: "10000000-0000-4000-8000-000000000014",
      name: "Orders dashboard",
      source: { sourceType: "dataTable", sourceId: tableId },
      selectedFields: [dateId, channelId],
      metrics: [],
      joins: [],
      runtimeControls: {
        dimensions: {
          allowedIds: [dateId, channelId, countryId],
          maxSelected: 2,
        },
      },
      createdAt: 0,
    } as Insight;

    const metadata = buildInsightModelMetadata(report, table, [table]);

    expect(metadata.fields.map((field) => field.id)).toEqual([
      dateId,
      channelId,
      countryId,
    ]);
  });
});
