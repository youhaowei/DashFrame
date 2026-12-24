import { measureChartDensity } from "@dashframe/engine";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { arrowIpcToJsonRows } from "./arrow-data-path";
import { NativeDuckDBEngine } from "./native-engine";

let engine: NativeDuckDBEngine;
const query = async (sql: string) =>
  arrowIpcToJsonRows(await engine.queryArrow(sql));

beforeEach(async () => {
  engine = new NativeDuckDBEngine();
  await engine.initialize();
  await engine.queryArrow(
    `CREATE TABLE orders AS SELECT TIMESTAMP '2024-01-01' + INTERVAL (i) HOUR AS at, i AS n, 'c' || (i % 120) AS customer FROM range(6672) t(i)`,
  );
});
afterEach(() => engine.dispose());

it("counts bars and, on a date axis, the bars each grouping would leave", async () => {
  expect(
    await measureChartDensity(
      { table: "orders", visualizationType: "barY", x: '"at"', y: '"n"' },
      query,
    ),
  ).toEqual({
    mark: "bar",
    count: 6672,
    limit: 100,
    tooDense: true,
    x: "date",
    y: "number",
    dates: {
      from: "2024-01-01",
      to: "2024-10-04",
      counts: { day: 278, week: 40, month: 10, year: 1 },
    },
  });
});

it("counts horizontal bars along y, and offers no dates for a text axis", async () => {
  const density = await measureChartDensity(
    { table: "orders", visualizationType: "barX", x: '"n"', y: '"customer"' },
    query,
  );
  expect(density).toMatchObject({ count: 120, tooDense: true, y: "other" });
  expect(density?.dates).toBeUndefined();
});

it("counts only the scatter rows that have both coordinates", async () => {
  await engine.queryArrow(
    "INSERT INTO orders SELECT NULL, i, 'c' FROM range(10000) t(i)",
  );
  expect(
    await measureChartDensity(
      { table: "orders", visualizationType: "dot", x: '"at"', y: '"n"' },
      query,
    ),
  ).toMatchObject({ mark: "point", count: 6672, tooDense: false });
});
