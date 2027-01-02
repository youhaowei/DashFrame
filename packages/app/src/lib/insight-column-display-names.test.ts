import {
  buildInsightAvailableFields,
  fieldIdToColumnAlias,
} from "@dashframe/engine";
import type { DataTable, Field, Insight, UUID } from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";
import { buildInsightColumnDisplayNames } from "./insight-column-display-names";

const BASE_TABLE_ID = "10101010-1010-1010-1010-101010101010" as UUID;

const createdBy: Field = {
  id: "b0b0b0b0-b0b0-b0b0-b0b0-b0b0b0b0b0b0" as UUID,
  name: "Created By",
  tableId: BASE_TABLE_ID,
  columnName: "created_by",
  type: "string",
};
const approvedBy: Field = {
  id: "c0c0c0c0-c0c0-c0c0-c0c0-c0c0c0c0c0c0" as UUID,
  name: "Approved By",
  tableId: BASE_TABLE_ID,
  columnName: "approved_by",
  type: "string",
};

const baseTable: DataTable = {
  id: BASE_TABLE_ID,
  name: "orders",
  dataSourceId: "33333333-3333-3333-3333-333333333333" as UUID,
  table: "orders.csv",
  fields: [createdBy, approvedBy],
  metrics: [],
  dataFrameId: "20202020-2020-2020-2020-202020202020" as UUID,
  createdAt: 0,
};

describe("buildInsightColumnDisplayNames", () => {
  it("labels repeated self-joins using the shared base-table instance key", () => {
    const insight: Insight = {
      id: "50505050-5050-5050-5050-505050505050" as UUID,
      name: "Orders hierarchy",
      source: { sourceType: "dataTable", sourceId: BASE_TABLE_ID },
      selectedFields: [],
      metrics: [],
      joins: [
        {
          type: "inner",
          rightTableId: BASE_TABLE_ID,
          leftKey: "created_by",
          rightKey: "approved_by",
        },
        {
          type: "inner",
          rightTableId: BASE_TABLE_ID,
          leftKey: "approved_by",
          rightKey: "created_by",
        },
      ],
      createdAt: 0,
    };
    const fields = buildInsightAvailableFields(
      baseTable,
      new Map([[BASE_TABLE_ID, baseTable]]),
      insight,
    );

    expect(fields).not.toBeNull();
    const labels = buildInsightColumnDisplayNames(insight, fields!, {
      baseTable,
      joinedTables: new Map([[BASE_TABLE_ID, baseTable]]),
    });

    expect(labels[fieldIdToColumnAlias(`${approvedBy.id}_j1`)]).toBe(
      "Approved By (approved_by)",
    );
  });
});
