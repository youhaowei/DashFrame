import { NativeDuckDBEngine } from "@dashframe/engine-server";
import type { DataFrameStorage } from "@dashframe/engine";
import type { UUID } from "@dashframe/types";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { createAssistantReadHost } from "../assistant-read-host";
import type { ApplicationOperations } from "./application";
import { countTableColumns, profileDataFrame } from "./column-profile";
import type { HostContext } from "./context";

const frameId = "11111111-1111-4111-8111-111111111111" as UUID;
const tableId = "22222222-2222-4222-8222-222222222222" as UUID;
const field = (id: string, type: string, sensitivity?: string) => ({
  id,
  tableId,
  name: id,
  columnName: `${id} column`,
  type,
  ...(sensitivity ? { sensitivity } : {}),
});
const fields = [
  field("amount", "number", "cleared"),
  field("salary", "number", "sensitive"),
  field("note", "string"),
];

let engine: NativeDuckDBEngine;
let ctx: HostContext;
beforeEach(async () => {
  engine = new NativeDuckDBEngine();
  await engine.initialize();
  const arrow = await engine.queryArrow(
    `SELECT CASE WHEN i < 3 THEN NULL ELSE i::DOUBLE END AS "amount column",
            90000::DOUBLE + i AS "salary column",
            'note ' || i AS "note column"
     FROM range(10) t(i)`,
  );
  const storage = {
    exists: async () => true,
    load: async () => arrow,
  } as unknown as DataFrameStorage;
  ctx = {
    principal: { kind: "service", credentialId: "agent" },
    metadata: {
      getDataTable: async () => ({ id: tableId, dataFrameId: frameId, fields }),
      // A frame as imports wrote it before profiles existed: schema only.
      getDataFrame: async () => ({
        id: frameId,
        storage: { type: "file", key: frameId },
        fieldIds: fields.map(({ id }) => id),
        rowCount: 10,
        analysis: {
          schema: fields.map(({ id, columnName, type }) => ({
            id,
            name: columnName,
            type,
          })),
        },
      }),
    },
    dataFrameStorage: storage,
    dataPlaneRuntime: engine,
  } as unknown as HostContext;
});
afterEach(() => engine.dispose());

describe("column profiles", () => {
  it("profiles an already imported frame for the person", async () => {
    const { columns } = await profileDataFrame(
      { ...ctx, principal: { kind: "user", userId: "u" } },
      { dataFrameId: frameId },
    );
    expect(columns).toMatchObject([
      { fieldId: "amount", nullCount: 3, cardinality: 7, min: 3, max: 9 },
      { fieldId: "salary", nullCount: 0, min: 90000 },
      { fieldId: "note", cardinality: 10 },
    ]);
  });

  it("gives agents counts of cleared columns and nothing else", async () => {
    expect(await countTableColumns(ctx, { dataTableId: tableId })).toEqual({
      rowCount: 10,
      columns: [{ fieldId: "amount", nullCount: 3, distinctCount: 7 }],
    });
  });

  it("drops counts of a column that only the draft restricts", async () => {
    const app: ApplicationOperations = {
      forPrincipal: () => app,
      execute: async (path, input) =>
        path === "countTableColumns"
          ? countTableColumns(ctx, input as { dataTableId: string })
          : { id: tableId, fields: [field("amount", "number", "sensitive")] },
    };
    const read = await createAssistantReadHost({ app }).readDataProfile({
      kind: "dataTable",
      id: tableId,
    });
    expect(read?.columns[0]?.stats).toEqual({ rowCount: 10 });
  });
});
