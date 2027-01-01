import type { DataTable, Field, Insight } from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";
import { SHARED_TOOLS, type SharedToolPort } from "./index";

const day: Field = {
  id: "day",
  name: "Day",
  columnName: "day",
  tableId: "orders",
  type: "date",
  sensitivity: "cleared",
};
const orders = {
  id: "orders",
  name: "Orders",
  dataSourceId: "source",
  table: "orders",
  dataFrameId: "frame",
  fields: [day],
  metrics: [],
  createdAt: 0,
} as DataTable;

const run = (name: string, port: Partial<SharedToolPort>, input: object) =>
  SHARED_TOOLS.find((tool) => tool.name === name)!.run(
    port as SharedToolPort,
    input,
  );

describe("shared tools", () => {
  it("refuses to average the latest date of an upstream insight", async () => {
    const latest = {
      id: "latest",
      name: "Latest",
      source: { sourceType: "dataTable", sourceId: "orders" },
      selectedFields: [],
      metrics: [
        {
          id: "last-day",
          name: "Last day",
          sourceTable: "orders",
          columnName: "day",
          aggregation: "max",
        },
      ],
      createdAt: 0,
    } as unknown as Insight;
    const lists = { dataTables: [orders], insights: [latest] };
    await expect(
      run(
        "propose_insight",
        {
          list: async (kind) =>
            (lists[kind as keyof typeof lists] ?? []) as never[],
        },
        {
          name: "Average",
          sourceType: "insight",
          sourceId: "latest",
          selectedFieldIds: [],
          metrics: [{ name: "Avg", aggregation: "avg", fieldId: "last-day" }],
        },
      ),
    ).rejects.toThrow("avg requires a numeric source field");
  });
});
