import {
  MAX_LOCAL_ARROW_BYTES,
  MAX_LOCAL_SOURCE_BYTES,
  type UUID,
} from "@dashframe/engine";
import { tableFromIPC } from "apache-arrow";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { csvToDataFrame } from "./index";

const originalTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "Pacific/Auckland";
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const DATA_TABLE_ID = "10000000-0000-4000-8000-000000000001" as UUID;

describe("CSV date ingestion", () => {
  it("preserves zoneless date-times as UTC calendar values", async () => {
    const result = await csvToDataFrame(
      [
        ["zoneless_t", "zoneless_space", "explicit_offset", "basic_offset"],
        [
          "2024-07-18T00:30:00",
          "2024-07-18 00:30:00",
          "2024-07-18T00:30:00+12:00",
          "2024-07-18T00:30:00+1200",
        ],
      ],
      DATA_TABLE_ID,
    );
    const row = tableFromIPC(result.arrowBuffer).get(0)?.toJSON();

    expect(row).toEqual({
      zoneless_t: Date.UTC(2024, 6, 18, 0, 30),
      zoneless_space: Date.UTC(2024, 6, 18, 0, 30),
      explicit_offset: Date.UTC(2024, 6, 17, 12, 30),
      basic_offset: Date.UTC(2024, 6, 17, 12, 30),
    });
  });

  it("preserves non-ISO date-like values as text", async () => {
    const raw = "2024/07/18 00:30:00";
    const result = await csvToDataFrame(
      [["legacy_date"], [raw]],
      DATA_TABLE_ID,
    );
    const row = tableFromIPC(result.arrowBuffer).get(0)?.toJSON();

    expect(result.fields[0]?.type).toBe("string");
    expect(row).toEqual({ legacy_date: raw });
  });

  it("preserves impossible ISO-shaped calendar values as text", async () => {
    const result = await csvToDataFrame(
      [
        ["invalid_date", "invalid_day", "invalid_hour"],
        ["2024-02-30", "2024-02-30T00:00:00", "2024-07-18T24:00:00"],
      ],
      DATA_TABLE_ID,
    );
    const row = tableFromIPC(result.arrowBuffer).get(0)?.toJSON();

    expect(result.fields.map((field) => field.type)).toEqual([
      "string",
      "string",
      "string",
    ]);
    expect(row).toEqual({
      invalid_date: "2024-02-30",
      invalid_day: "2024-02-30T00:00:00",
      invalid_hour: "2024-07-18T24:00:00",
    });
  });

  it("reads a column of calendar months as dates, and look-alike codes as text", async () => {
    const result = await csvToDataFrame(
      [
        ["month", "bad_month", "part", "month_or_total", "month_or_day"],
        ["2024-01", "2024-01", "2024-01", "2024-01", "2024-01"],
        ["2024-02", "2024-13", "3100-07", "Total", "2024-02-13"],
      ],
      DATA_TABLE_ID,
    );
    const rows = tableFromIPC(result.arrowBuffer)
      .toArray()
      .map((row) => row.toJSON());

    expect(result.fields.map((field) => field.type)).toEqual([
      "date",
      "string",
      "string",
      "string",
      "string",
    ]);
    expect(rows.map((row) => row.month)).toEqual([
      Date.UTC(2024, 0, 1),
      Date.UTC(2024, 1, 1),
    ]);
    expect(rows[1]).toMatchObject({
      bad_month: "2024-13",
      part: "3100-07",
      month_or_total: "Total",
      month_or_day: "2024-02-13",
    });
  });

  it("preserves every value when a column contains mixed types", async () => {
    const result = await csvToDataFrame(
      [
        ["date_or_sku", "number_or_label", "boolean_or_label"],
        ["2024-07-18T00:30:00", "42", "true"],
        ["SKU-A", "N/A", "pending"],
      ],
      DATA_TABLE_ID,
    );
    const rows = tableFromIPC(result.arrowBuffer)
      .toArray()
      .map((row) => row.toJSON());

    expect(result.fields.map((field) => field.type)).toEqual([
      "string",
      "string",
      "string",
    ]);
    expect(rows).toEqual([
      {
        date_or_sku: "2024-07-18T00:30:00",
        number_or_label: "42",
        boolean_or_label: "true",
      },
      {
        date_or_sku: "SKU-A",
        number_or_label: "N/A",
        boolean_or_label: "pending",
      },
    ]);
  });

  it("keeps fractional-second timestamps typed as dates", async () => {
    const result = await csvToDataFrame(
      [["date"], ["2024-07-18T00:30:00.123"]],
      DATA_TABLE_ID,
    );
    const value = tableFromIPC(result.arrowBuffer).get(0)?.toJSON().date;

    expect(result.fields[0]?.type).toBe("date");
    expect(value).toBe(Date.UTC(2024, 6, 18, 0, 30, 0, 123));
  });
});

describe("CSV Arrow ingestion budget", () => {
  it("keeps expansion-heavy source uploads below a conservative encoded budget", async () => {
    const columnCount = 50;
    const rows = Array.from({ length: 2_000 }, () => [
      "x",
      ...Array.from({ length: columnCount - 1 }, () => ""),
    ]);
    const data = [
      Array.from({ length: columnCount }, (_, index) => `c${index}`),
      ...rows,
    ];
    const sourceBytes = new TextEncoder().encode(
      data.map((row) => row.join(",")).join("\n"),
    ).byteLength;

    const result = await csvToDataFrame(data, DATA_TABLE_ID);

    // Empty strings are cheap in CSV but Arrow still stores a four-byte
    // offset for each cell. This is the concrete expansion the former equal
    // 100MB source/Arrow caps failed to account for.
    const measuredExpansion = result.arrowBuffer.byteLength / sourceBytes;
    expect(measuredExpansion).toBeGreaterThan(3);
    expect(
      Math.ceil(MAX_LOCAL_SOURCE_BYTES * measuredExpansion),
    ).toBeLessThanOrEqual(MAX_LOCAL_ARROW_BYTES);
  });
});
