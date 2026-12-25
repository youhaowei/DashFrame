import {
  Bool,
  DateDay,
  Dictionary,
  Float32,
  Float64,
  Int32,
  makeData,
  makeVector,
  Table,
  tableFromIPC,
  tableToIPC,
  TimestampMicrosecond,
  TimestampMillisecond,
  Utf8,
  vectorFromArray,
} from "apache-arrow";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { NativeDuckDBEngine } from "./native-engine";

let engine: NativeDuckDBEngine | undefined;

afterEach(async () => {
  await engine?.dispose();
  engine = undefined;
});

async function stored(table: Table): Promise<Table> {
  engine = new NativeDuckDBEngine();
  await engine.registerArrowTable("t", tableToIPC(table));
  return tableFromIPC(
    await engine.queryArrow('SELECT * FROM "t" ORDER BY rowid'),
  );
}

const values = (table: Table, name: string) => [
  ...(table.getChild(name) ?? []),
];

describe("appendArrowBatches", () => {
  it("keeps every value in its row across vectors of 2,048 rows", async () => {
    // 5,000 rows end inside a third vector; the odd periods move the gaps and
    // the text widths to different places in each one.
    const rows = Array.from({ length: 5_000 }, (_, row) => row);
    const texts = [
      "",
      "a",
      "twelve bytes",
      "thirteen byte",
      "客户甲乙",
      "客户甲乙丙",
      "nul\0inside",
      null,
    ];
    const columns = {
      double: rows.map((row) => (row % 3 ? row / 7 : null)),
      float: rows.map((row) => (row % 5 ? row / 4 : null)),
      int: rows.map((row) => (row % 7 ? -row : null)),
      bool: rows.map((row) => (row % 11 ? row % 2 === 0 : null)),
      millis: rows.map((row) => (row % 13 ? (row - 9) * 86_399_999 : null)),
      micros: rows.map((row) => (row % 13 ? row * 1_000 : null)),
      day: rows.map((row) => (row % 17 ? (row - 9) * 86_400_000 : null)),
      text: rows.map((row) => texts[row % texts.length] ?? null),
      ascii: rows.map((row) => `row ${row}`),
      category: rows.map((row) => (row % 19 ? `category ${row % 4}` : null)),
    };
    const result = await stored(
      new Table({
        double: vectorFromArray(columns.double, new Float64()),
        float: vectorFromArray(columns.float, new Float32()),
        int: vectorFromArray(columns.int, new Int32()),
        bool: vectorFromArray(columns.bool, new Bool()),
        millis: vectorFromArray(columns.millis, new TimestampMillisecond()),
        micros: vectorFromArray(columns.micros, new TimestampMicrosecond()),
        day: vectorFromArray(columns.day, new DateDay()),
        text: vectorFromArray(columns.text, new Utf8()),
        ascii: vectorFromArray(columns.ascii, new Utf8()),
        category: vectorFromArray(
          columns.category,
          new Dictionary(new Utf8(), new Int32()),
        ),
      }),
    );
    expect(
      Object.fromEntries(
        Object.keys(columns).map((name) => [name, values(result, name)]),
      ),
    ).toEqual(columns);
  });

  it("refuses a timestamp too large for DuckDB instead of storing another date", async () => {
    // 2 ** 63 microseconds is the first instant that does not fit.
    const tooLarge = (nullBitmap: number) =>
      new Table({
        at: makeVector(
          makeData({
            type: new TimestampMillisecond(),
            length: 2,
            nullBitmap: Uint8Array.of(nullBitmap),
            data: BigInt64Array.of(1_000n, 9_223_372_036_854_776n),
          }),
        ),
      });
    await expect(stored(tooLarge(0b11))).rejects.toThrow();
    // Refused while loading, not only when the wrapped date was read back.
    expect(engine?.hasTable("t")).toBe(false);
    await engine?.dispose();
    // The same bytes under an unset cell are leftovers, not a value.
    expect(values(await stored(tooLarge(0b01)), "at")).toEqual([1_000, null]);
  });

  it("never hands DuckDB text that is not valid by itself", async () => {
    const text = (bytes: number[], ...valueOffsets: number[]) =>
      new Table({
        text: makeVector(
          makeData({
            type: new Utf8(),
            length: valueOffsets.length - 1,
            nullCount: 0,
            valueOffsets: Int32Array.from(valueOffsets),
            data: Uint8Array.from(bytes),
          }),
        ),
      });
    expect(
      values(await stored(text([0x61, 0xff, 0x62], 0, 1, 3)), "text"),
    ).toEqual(["a", "\ufffdb"]);
    await engine?.dispose();
    // One character whose two bytes are split between two cells.
    expect(values(await stored(text([0xc3, 0xa9], 0, 1, 2)), "text")).toEqual([
      "\ufffd",
      "\ufffd",
    ]);
    await engine?.dispose();
    // Offsets that run backwards and past the end must not be read as lengths.
    expect(
      values(await stored(text([0x61, 0x62, 0x63], 0, 3, 1, 900)), "text"),
    ).toHaveLength(3);
  });
});
