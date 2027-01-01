import { describe, expect, it, vi } from "vite-plus/test";
import { Table, tableToIPC, vectorFromArray } from "apache-arrow";
import {
  fieldIdToColumnAlias,
  frameTableName,
  metricIdToColumnAlias,
} from "@dashframe/engine";
import type { DataTable, Field } from "@dashframe/types";

import type { HostContext } from "../context";
import type { EffectiveInsightDefinition } from "./materializer";
import { productionMaterializerDependencies } from "./production";

const tableId = "10000000-0000-4000-8000-000000000001";
const frameId = "10000000-0000-4000-8000-000000000002";
const countryId = "20000000-0000-4000-8000-000000000001";
const channelId = "20000000-0000-4000-8000-000000000002";
const dateId = "20000000-0000-4000-8000-000000000003";
const revenueFieldId = "20000000-0000-4000-8000-000000000004";
const revenueMetricId = "30000000-0000-4000-8000-000000000001";
const ordersMetricId = "30000000-0000-4000-8000-000000000002";
const fields: Field[] = [
  {
    id: countryId,
    tableId,
    name: "Country",
    columnName: "country",
    type: "string",
  },
  {
    id: channelId,
    tableId,
    name: "Channel",
    columnName: "channel",
    type: "string",
  },
  {
    id: dateId,
    tableId,
    name: "Date",
    columnName: "occurred_at",
    type: "date",
  },
  {
    id: revenueFieldId,
    tableId,
    name: "Revenue",
    columnName: "revenue",
    type: "number",
  },
];
const dataTable: DataTable = {
  id: tableId,
  dataSourceId: "source-1",
  name: "Sales",
  table: "sales",
  fields,
  metrics: [],
  dataFrameId: frameId,
  createdAt: 0,
};
const metrics = [
  {
    id: revenueMetricId,
    name: "Revenue",
    sourceTable: tableId,
    columnName: "revenue",
    aggregation: "sum" as const,
  },
  {
    id: ordersMetricId,
    name: "Orders",
    sourceTable: tableId,
    aggregation: "count" as const,
  },
];

function arrowWithColumns(names: readonly string[]): Uint8Array {
  return tableToIPC(
    new Table(
      Object.fromEntries(names.map((name) => [name, vectorFromArray([1])])),
    ),
  );
}

function inspect(
  insight: EffectiveInsightDefinition,
  names: readonly string[],
) {
  return productionMaterializerDependencies().inspect(arrowWithColumns(names), {
    insight,
    tables: new Map([[tableId, dataTable]]),
  });
}

describe("production result inspection", () => {
  it("reports categorical date presentation columns with transformed types", () => {
    const date = fieldIdToColumnAlias(dateId);
    const schema = inspect(
      {
        baseTableId: tableId,
        selectedFields: [dateId],
        metrics: [metrics[0]!],
        presentation: {
          dimensions: [dateId],
          transforms: {
            [dateId]: { kind: "categorical", groupBy: "monthName" },
          },
        },
      },
      [date, metricIdToColumnAlias(revenueMetricId)],
    ).schema;

    expect(schema[0]).toMatchObject({ id: date, type: "string" });
  });
});

describe("production presentation sources", () => {
  it("reuses a loaded local frame only after proving this table owns it", async () => {
    const owned = {
      id: frameId,
      sourceId: "source-1",
      definitionId: tableId,
      storage: { type: "file", key: frameId },
      fieldIds: fields.map((field) => field.id),
      rowCount: 3,
    };
    let frame: unknown = owned;
    const load = vi.fn();
    const context = {
      metadata: {
        getDataTable: async () => dataTable,
        getDataSource: async () => ({
          id: "source-1",
          kind: "local",
          config: null,
        }),
        getDataFrame: async () => frame,
      },
      dataFrameStorage: { load },
      dataPlaneRuntime: {
        hasTable: (name: string) => name === frameTableName(frameId),
      },
    } as unknown as HostContext;
    const resolveSource = productionMaterializerDependencies().resolveSource;

    const reused = await resolveSource(context, tableId);
    expect(reused).toMatchObject({ existingFrameId: frameId, rowCount: 3 });
    expect(reused.arrow).toBeUndefined();
    expect(load).not.toHaveBeenCalled();

    const presentation = () =>
      resolveSource(context, tableId, undefined, undefined, true);
    frame = owned;
    await expect(presentation()).resolves.toMatchObject({
      existingFrameId: frameId,
      rowCount: 3,
    });
    for (frame of [
      { ...owned, definitionId: "another-table" },
      { ...owned, sourceId: "another-source" },
      { ...owned, storage: { type: "file", key: "another-frame" } },
      undefined,
    ]) {
      await expect(resolveSource(context, tableId)).rejects.toThrow(
        "TARGET_NOT_READY",
      );
      await expect(presentation()).rejects.toThrow("TARGET_NOT_READY");
    }
    expect(load).not.toHaveBeenCalled();
  });
  it("rejects malformed field ids on warm reuse exactly as a cold load does", async () => {
    const ids = fields.map((field) => field.id);
    let loaded = true;
    let fieldIds = ids;
    const context = {
      metadata: {
        getDataTable: async () => dataTable,
        getDataSource: async () => ({
          id: "source-1",
          kind: "local",
          config: null,
        }),
        getDataFrame: async () => ({
          id: frameId,
          sourceId: "source-1",
          definitionId: tableId,
          storage: { type: "file", key: frameId },
          fieldIds,
          rowCount: 1,
        }),
      },
      dataFrameStorage: {
        load: async () =>
          arrowWithColumns(
            fields.map((field) => field.columnName ?? field.name),
          ),
      },
      dataPlaneRuntime: { hasTable: () => loaded },
    } as unknown as HostContext;
    const resolveSource = productionMaterializerDependencies().resolveSource;

    for (loaded of [true, false])
      await expect(resolveSource(context, tableId)).resolves.toMatchObject({
        rowCount: 1,
      });
    for (fieldIds of [
      [ids[0]!, ids[0]!, ids[2]!, ids[3]!],
      [ids[1]!, ids[0]!, ids[2]!, ids[3]!],
      [...ids.slice(0, 3), "another-field"],
    ]) {
      for (loaded of [true, false]) {
        await expect(resolveSource(context, tableId)).rejects.toThrow(
          "FETCH_EXECUTION_FAILED",
        );
      }
    }
  });
});
