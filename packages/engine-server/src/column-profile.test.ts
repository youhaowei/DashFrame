import { profileColumns } from "@dashframe/engine";
import type { ColumnType } from "@dashframe/types";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { arrowIpcToJsonRows } from "./arrow-data-path";
import { NativeDuckDBEngine } from "./native-engine";

let engine: NativeDuckDBEngine;
const query = async (sql: string) =>
  arrowIpcToJsonRows(await engine.queryArrow(sql));
const profile = (table: string, columns: Record<string, ColumnType>) =>
  profileColumns(
    {
      table,
      columns: Object.entries(columns).map(([name, type]) => ({
        fieldId: `id-${name}`,
        name,
        type,
      })),
    },
    query,
  );

beforeEach(async () => {
  engine = new NativeDuckDBEngine();
  await engine.initialize();
});
afterEach(() => engine.dispose());

it("counts every row, not a sample, for each column type", async () => {
  await engine.queryArrow(
    `CREATE TABLE t AS SELECT
       CASE WHEN i % 10 = 0 THEN NULL ELSE i::DOUBLE END AS "a ""b""",
       TIMESTAMP '2024-01-01' + INTERVAL (i) DAY AS at,
       i % 4 = 0 AS ok,
       'c' || (i % 7) AS label
     FROM range(1000) r(i)`,
  );
  const [amount, at, ok, label] = await profile("t", {
    'a "b"': "number",
    at: "date",
    ok: "boolean",
    label: "string",
  });
  expect(amount).toMatchObject({
    fieldId: 'id-a "b"',
    nullCount: 100,
    cardinality: 900,
    min: 1,
    max: 999,
  });
  expect(at).toMatchObject({
    nullCount: 0,
    cardinality: 1000,
    minDate: Date.UTC(2024, 0, 1),
    maxDate: Date.UTC(2024, 0, 1000),
  });
  expect(ok).toMatchObject({ trueCount: 250, falseCount: 750 });
  expect(label).toMatchObject({ cardinality: 7, semantic: "categorical" });
});

it("reports no range for a column with no usable values", async () => {
  await engine.queryArrow(
    `CREATE TABLE t AS SELECT NULL::DOUBLE AS n, 'NaN'::DOUBLE AS nan, NULL::TIMESTAMP AS d FROM range(3)`,
  );
  expect(
    await profile("t", { n: "number", nan: "number", d: "date" }),
  ).toMatchObject([
    { dataType: "unknown", nullCount: 3, cardinality: 0 },
    { dataType: "unknown", nullCount: 0 },
    { dataType: "unknown", nullCount: 3, cardinality: 0 },
  ]);
});

it("recognizes what text values are", async () => {
  await engine.queryArrow(
    `CREATE TABLE t AS SELECT
       CASE WHEN i % 10 = 0 THEN 'none' ELSE 'u' || i || '@example.com' END AS contact,
       uuid()::VARCHAR AS ref,
       'https://example.com/' || i AS link,
       'note number ' || i || ' about an order' AS note
     FROM range(100) r(i)`,
  );
  expect(
    await profile("t", {
      contact: "string",
      ref: "string",
      link: "string",
      note: "string",
    }),
  ).toMatchObject([
    { semantic: "email" },
    { semantic: "uuid" },
    { semantic: "url" },
    { semantic: "text" },
  ]);
});

it("keeps every statement within the hosted sandbox's 32 KiB limit", async () => {
  const names = Array.from(
    { length: 60 },
    (_, i) => `客户备注 "${i}" ${"x".repeat(40)}`,
  );
  await engine.queryArrow(
    `CREATE TABLE t AS SELECT ${names
      .map((name, i) => `'v${i}' AS "${name.replaceAll('"', '""')}"`)
      .join(", ")}`,
  );
  const sizes: number[] = [];
  const profiles = await profileColumns(
    {
      table: "t",
      columns: names.map((name) => ({ fieldId: name, name, type: "string" })),
    },
    (sql) => {
      sizes.push(Buffer.byteLength(sql));
      return query(sql);
    },
  );
  expect(Math.max(...sizes)).toBeLessThan(32 * 1024);
  expect(profiles.map(({ fieldId }) => fieldId)).toEqual(names);
  expect(profiles[59]?.sampleValues).toEqual(["v59"]);
});
