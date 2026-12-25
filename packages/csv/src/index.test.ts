import {
  HOSTED_FILE_SOURCE_LIMIT_MB,
  MAX_HOSTED_ARROW_BYTES,
  type UUID,
} from "@dashframe/engine";
import { tableFromIPC } from "apache-arrow";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { csvToDataFrame, decodeText } from "./index";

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

  it("preserves dates it cannot place as text", async () => {
    const raw = "18/2024/07";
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
        ["SKU-A", "many", "pending"],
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
        number_or_label: "many",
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

describe("values as exports write them", () => {
  async function column(
    values: string[],
    options: Parameters<typeof csvToDataFrame>[2],
    alongside: string[] = [],
  ) {
    const result = await csvToDataFrame(
      [
        ["value", "other"],
        ...values.map((value, i) => [value, alongside[i] ?? "x"]),
      ],
      DATA_TABLE_ID,
      options,
    );
    return {
      type: result.fields[0]!.type,
      values: tableFromIPC(result.arrowBuffer)
        .toArray()
        .map((row) => row.toJSON().value),
    };
  }

  const EU = { delimiter: ";", dayFirst: false };
  it.each<[string, string[], number[] | null, typeof EU?]>([
    ["money", ["$1,240.50", "$310.00", "-$5"], [1240.5, 310, -5]],
    ["accounting negatives", ["(1,200)", "15"], [-1200, 15]],
    ["percentages", ["7%", "12.5%"], [0.07, 0.125]],
    ["placeholders", ["42", "N/A", "-"], [42, NaN, NaN]],
    ["decimal commas", ["1.240,50 €", "310,00 €"], [1240.5, 310], EU],
    ["grouping in a decimal-comma file", ["1.240", "3,5"], [1240, 3.5], EU],
    ["plain decimals in a semicolon file", ["1.240", "2.5"], [1.24, 2.5], EU],
    // Converting these would change what they say.
    ["mixed currencies", ["$5", "€5"], null],
    ["a bare number among percentages", ["12%", "12"], null],
    ["leading zeros", ["00123", "94110"], null],
    ["ids too long for a number", ["12345678901234567", "1"], null],
    ["comma lists", ["1,2", "3,4"], null],
    ["misplaced grouping", ["1,24", "$3"], null],
  ])("reads %s", async (_label, raw, numbers, options) => {
    const result = await column(raw, options);
    expect(result).toEqual(
      numbers
        ? {
            type: "number",
            values: numbers.map((n) => (Number.isNaN(n) ? null : n)),
          }
        : { type: "string", values: raw },
    );
  });

  it("does not take a decimal comma from a text column", async () => {
    const result = await column(["1.250", "2.500"], EU, ["1,2", "foo"]);
    expect(result).toEqual({ type: "number", values: [1.25, 2.5] });
  });

  const MAR_4 = Date.UTC(2026, 2, 4);
  const APR_3 = Date.UTC(2026, 3, 3);
  it.each<[string, string[], number[] | null, boolean?, string[]?]>([
    [
      "month first",
      ["03/14/2026", "03/04/2026"],
      [Date.UTC(2026, 2, 14), MAR_4],
      true,
    ],
    ["day first", ["14/03/2026", "03/04/2026"], [Date.UTC(2026, 2, 14), APR_3]],
    [
      "the locale's order when the file is silent",
      ["03/04/2026"],
      [APR_3],
      true,
    ],
    [
      "the order another column settles",
      ["03/04/2026"],
      [MAR_4],
      true,
      ["12/31/2026"],
    ],
    ["dots as day first", ["03.04.2026"], [APR_3]],
    ["two-digit years", ["3/4/26"], [MAR_4]],
    ["named months", ["Mar 4, 2026", "March 4, 2026"], [MAR_4, MAR_4]],
    [
      "12-hour clocks",
      ["3/4/2026 12:05 AM", "3/4/2026 1:05:09 PM"],
      [MAR_4 + 300_000, MAR_4 + 47_109_000],
    ],
    ["slashes, year first", ["2026/03/04 00:30:00"], [MAR_4 + 1_800_000]],
    ["version numbers", ["1.2.10", "1.3.11"], null],
    ["impossible days", ["02/30/2026"], null],
    ["orders that disagree", ["03/14/2026", "14/03/2026"], null],
  ])(
    "reads dates: %s",
    async (_label, raw, dates, dayFirst = false, other = []) => {
      expect(await column(raw, { dayFirst }, other)).toEqual(
        dates
          ? { type: "date", values: dates }
          : { type: "string", values: raw },
      );
    },
  );

  it("keeps every column when headings repeat or are missing", async () => {
    const result = await csvToDataFrame(
      [
        ["total", "total", "", "total 2"],
        ["1", "2", "3", "4"],
      ],
      DATA_TABLE_ID,
    );
    expect(tableFromIPC(result.arrowBuffer).get(0)?.toJSON()).toEqual({
      total: 1,
      "total 3": 2,
      "Column 3": 3,
      "total 2": 4,
    });
  });
});

describe("decodeText", () => {
  it.each([
    ["UTF-8 with a mark", [0xef, 0xbb, 0xbf, 0x61], "a"],
    ["UTF-16", [0xff, 0xfe, 0x2d, 0x4e], "中"],
    ["Chinese Windows", [0xd6, 0xd0, 0xb9, 0xfa, 0x2c, 0x31], "中国,1"],
    ["traditional characters", [0xe4, 0x4e, 0xca, 0xdb, 0x2c, 0x31], "銷售,1"],
    [
      "Western letters in pairs",
      [0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72],
      "Müller",
    ],
    ["Western Windows", [0x63, 0x61, 0x66, 0xe9, 0x2c, 0x31], "café,1"],
  ])("reads %s", (_label, bytes, text) => {
    expect(decodeText(new Uint8Array(bytes))).toBe(text);
  });
});

describe("CSV Arrow ingestion budget", () => {
  it("keeps expansion-heavy uploads to a shared host below a conservative encoded budget", async () => {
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
      Math.ceil(HOSTED_FILE_SOURCE_LIMIT_MB * 1024 * 1024 * measuredExpansion),
    ).toBeLessThanOrEqual(MAX_HOSTED_ARROW_BYTES);
  });
});
