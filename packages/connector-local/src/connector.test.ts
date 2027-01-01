/**
 * Unit tests for LocalFileConnector
 *
 * Tests cover:
 * - File size validation (source and encoded ingestion limits)
 * - File extension validation
 * - CSV parsing delegation
 * - JSON parsing delegation
 * - Error handling for invalid content
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { LocalFileConnector } from "./connector";

// Mock the format converters to isolate connector dispatch.
vi.mock("@dashframe/csv", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dashframe/csv")>()),
  parseCSV: vi.fn((text: string) => {
    // Simple mock implementation
    const lines = text.split("\n").filter((line) => line.trim());
    return lines.map((line) => line.split(","));
  }),
  csvToDataFrame: vi.fn().mockResolvedValue({
    arrowBuffer: new Uint8Array([1]),
    fields: [],
    sourceSchema: { columns: [], version: 1, lastSyncedAt: Date.now() },
    rowCount: 2,
    columnCount: 3,
  }),
}));

vi.mock("@dashframe/json", () => ({
  jsonToDataFrame: vi.fn().mockResolvedValue({
    arrowBuffer: new Uint8Array([2]),
    fields: [],
    sourceSchema: { columns: [], version: 1, lastSyncedAt: Date.now() },
    rowCount: 1,
    columnCount: 2,
  }),
}));

type TableId = `${string}-${string}-${string}-${string}-${string}`;

describe("LocalFileConnector", () => {
  let connector: LocalFileConnector;

  beforeEach(() => {
    connector = new LocalFileConnector();
    vi.clearAllMocks();
  });

  describe("workbooks", () => {
    it("opens each sheet that holds a table, without what surrounds it", async () => {
      const bytes = readFileSync(
        new URL("./fixtures/workbook.xlsx", import.meta.url),
      );
      const tables = await connector.openTables(new File([bytes], "Q1.xlsx"));
      expect(tables.map(({ name }) => name)).toEqual(["Q1 - Orders", "Q1"]);

      const { csvToDataFrame } = await import("@dashframe/csv");
      await tables[0]!.parse("test-uuid" as TableId);
      expect(vi.mocked(csvToDataFrame).mock.calls[0]![0]).toEqual([
        ["Order", "Placed", "Amount", "Share", "Postcode", "Paid"],
        ["1", "2026-03-14", "1240.5", "0.07", "00123", "true"],
        ["2", "2026-03-15T09:30:00.000Z", "", "0.5", "94110", "false"],
      ]);

      // A heading row with one name is not a title.
      await tables[1]!.parse("test-uuid" as TableId);
      expect(vi.mocked(csvToDataFrame).mock.calls[1]![0]).toEqual([
        ["Region", "", ""],
        ["West", "100", "20"],
      ]);
    });
  });
});
