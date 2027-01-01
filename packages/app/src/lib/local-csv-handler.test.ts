import type { DataTable, Field, Metric, UUID } from "@dashframe/types";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const {
  mockDeleteEmptyDataTable,
  mockGetDataTable,
  mockGetOrCreateDataSourceByType,
  mockIngestLocalDataFrame,
} = vi.hoisted(() => ({
  mockDeleteEmptyDataTable: vi.fn(),
  mockGetDataTable: vi.fn(),
  mockGetOrCreateDataSourceByType: vi.fn(),
  mockIngestLocalDataFrame: vi.fn(),
}));

vi.mock("@/lib/data-access/data-frames", () => ({
  ingestLocalDataFrame: mockIngestLocalDataFrame,
}));
vi.mock("@/lib/data-access/data-sources", () => ({
  getOrCreateDataSourceByType: mockGetOrCreateDataSourceByType,
}));
vi.mock("@/lib/data-access/data-tables", () => ({
  createDataTable: vi.fn(),
  deleteEmptyDataTable: mockDeleteEmptyDataTable,
  getDataTable: mockGetDataTable,
  makeDefaultCountMetric: (tableId: UUID) => ({
    id: "count-metric-id" as UUID,
    name: "Count",
    tableId,
    columnName: undefined,
    aggregation: "count" as const,
  }),
}));

import { handleFileConnectorResult } from "./local-csv-handler";

const TABLE_ID = "table-id" as UUID;
const EXISTING_FIELD_ID = "existing-field-id" as UUID;
const NEW_FIELD_ID = "new-field-id" as UUID;
const DATA_SOURCE_ID = "data-source-id" as UUID;

const existingField: Field = {
  id: EXISTING_FIELD_ID,
  name: "amount",
  tableId: TABLE_ID,
  columnName: "amount",
  type: "number",
  sensitivity: "cleared",
  sensitivityReason: "Cleared by you",
  sensitivitySource: "user",
};

const parsedFields: Field[] = [
  {
    id: NEW_FIELD_ID,
    name: "amount",
    tableId: TABLE_ID,
    columnName: "amount",
    type: "string",
  },
  {
    id: "new-column-id" as UUID,
    name: "created_at",
    tableId: TABLE_ID,
    columnName: "created_at",
    type: "date",
  },
];

const existingTable: DataTable = {
  id: TABLE_ID,
  dataSourceId: DATA_SOURCE_ID,
  name: "orders",
  table: "orders.csv",
  fields: [existingField],
  metrics: [],
  dataFrameId: "data-frame-id" as UUID,
  createdAt: 0,
};

const parsedResult = {
  arrowBuffer: new Uint8Array([1, 2, 3]),
  primaryKey: "amount",
  fields: parsedFields,
  sourceSchema: {
    columns: [
      { name: "amount", type: "string" },
      { name: "created_at", type: "date" },
    ],
    version: 1,
    lastSyncedAt: 1,
  },
  rowCount: 1,
  columnCount: 2,
};

const replacementHandlers = [
  {
    name: "handleFileConnectorResult",
    replace: (result = parsedResult) =>
      handleFileConnectorResult("orders.csv", result as never, {
        overrideTableId: TABLE_ID,
      }),
  },
];

describe("file table replacement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetOrCreateDataSourceByType.mockResolvedValue({ id: DATA_SOURCE_ID });
    mockGetDataTable.mockResolvedValue(existingTable);
    mockIngestLocalDataFrame.mockResolvedValue({
      dataFrameId: "replacement-data-frame-id" as UUID,
      rowCount: 1,
      columnCount: 2,
    });
  });

  it.each(replacementHandlers)(
    "$name retains matching field identities but resets cleared sensitivity",
    async ({ replace }) => {
      await replace();

      expect(mockIngestLocalDataFrame).toHaveBeenNthCalledWith(
        1,
        TABLE_ID,
        parsedResult.arrowBuffer,
        parsedResult.primaryKey,
        {
          expectedDataFrameId: existingTable.dataFrameId,
          name: "orders",
          table: "orders.csv",
          sourceSchema: parsedResult.sourceSchema,
          fields: [
            {
              ...parsedFields[0],
              id: EXISTING_FIELD_ID,
              sensitivity: "unclassified",
              sensitivityReason: undefined,
              sensitivitySource: undefined,
            },
            parsedFields[1],
          ],
          metrics: expect.any(Array),
        },
      );
    },
  );

  it.each(replacementHandlers)(
    "$name retains confirmed-sensitive fields across replacement",
    async ({ replace }) => {
      mockGetDataTable.mockResolvedValue({
        ...existingTable,
        fields: [
          {
            ...existingField,
            sensitivity: "sensitive",
            sensitivityReason: "Contains payment data",
            sensitivitySource: "classifier",
          },
        ],
      });

      await replace();

      expect(mockIngestLocalDataFrame).toHaveBeenNthCalledWith(
        1,
        TABLE_ID,
        parsedResult.arrowBuffer,
        parsedResult.primaryKey,
        expect.objectContaining({
          fields: [
            {
              ...parsedFields[0],
              id: EXISTING_FIELD_ID,
              sensitivity: "sensitive",
              sensitivityReason: "Contains payment data",
              sensitivitySource: "classifier",
            },
            parsedFields[1],
          ],
        }),
      );
    },
  );

  it.each(replacementHandlers)(
    "$name drops metrics for removed columns but keeps Count",
    async ({ replace }) => {
      const countMetric: Metric = {
        id: "count-metric-id" as UUID,
        name: "Count",
        tableId: TABLE_ID,
        aggregation: "count",
      };
      const amountMetric: Metric = {
        id: "amount-metric-id" as UUID,
        name: "Sum of amount",
        tableId: TABLE_ID,
        columnName: "amount",
        aggregation: "sum",
      };
      mockGetDataTable.mockResolvedValue({
        ...existingTable,
        metrics: [amountMetric, countMetric],
      });
      const resultWithoutAmount = {
        ...parsedResult,
        fields: [parsedFields[1]],
        sourceSchema: {
          ...parsedResult.sourceSchema,
          columns: [{ name: "created_at", type: "date" }],
        },
        columnCount: 1,
      };

      await replace(resultWithoutAmount);

      expect(mockIngestLocalDataFrame).toHaveBeenNthCalledWith(
        1,
        TABLE_ID,
        resultWithoutAmount.arrowBuffer,
        resultWithoutAmount.primaryKey,
        expect.objectContaining({
          fields: [parsedFields[1]],
          metrics: [countMetric],
        }),
      );
    },
  );

  it("matches user-renamed fields by source column name", async () => {
    mockGetDataTable.mockResolvedValue({
      ...existingTable,
      fields: [{ ...existingField, name: "Revenue" }],
    });

    await replacementHandlers[0].replace();

    expect(mockIngestLocalDataFrame).toHaveBeenNthCalledWith(
      1,
      TABLE_ID,
      parsedResult.arrowBuffer,
      parsedResult.primaryKey,
      expect.objectContaining({
        fields: [
          {
            ...parsedFields[0],
            id: EXISTING_FIELD_ID,
            sensitivity: "unclassified",
            sensitivityReason: undefined,
            sensitivitySource: undefined,
          },
          parsedFields[1],
        ],
      }),
    );
  });
});

describe("new file table upload failure", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetOrCreateDataSourceByType.mockResolvedValue({ id: DATA_SOURCE_ID });
    mockIngestLocalDataFrame.mockRejectedValue(new Error("connection dropped"));
  });

  it("asks to remove the table it created, without waiting on the removal", async () => {
    // DashFrame is down: the removal never settles, yet the upload error
    // still reaches the caller.
    mockDeleteEmptyDataTable.mockReturnValue(new Promise(() => {}));

    await expect(
      handleFileConnectorResult("orders.csv", parsedResult as never),
    ).rejects.toThrow("connection dropped");
    expect(mockDeleteEmptyDataTable).toHaveBeenCalledWith(
      expect.stringMatching(/./),
    );
  });

  it("skips table deletion when the upload outcome is unknown (HOST_UNREACHABLE)", async () => {
    const { HostOperationError } = await import("@/data/host");
    mockIngestLocalDataFrame.mockRejectedValueOnce(
      new HostOperationError("interrupted", undefined, "HOST_UNREACHABLE"),
    );

    await expect(
      handleFileConnectorResult("orders.csv", parsedResult as never),
    ).rejects.toThrow("interrupted");
    expect(mockDeleteEmptyDataTable).not.toHaveBeenCalled();
  });
});
