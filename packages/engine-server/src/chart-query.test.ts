import {
  buildChartQuery,
  buildThinnedChartQuery,
  type ChartQueryInput,
} from "@dashframe/engine";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { arrowIpcToJsonRows } from "./arrow-data-path";
import { NativeDuckDBEngine } from "./native-engine";

const PIXELS = 100;
type Row = Record<string, unknown>;

let engine: NativeDuckDBEngine;
const query = async (sql: string): Promise<Row[]> =>
  arrowIpcToJsonRows(await engine.queryArrow(sql));

beforeEach(async () => {
  engine = new NativeDuckDBEngine();
  await engine.initialize();
  await engine.queryArrow(
    `CREATE TABLE readings AS SELECT TIMESTAMP '2024-01-01' + INTERVAL (i) MINUTE AS at, i AS n, CASE WHEN i = 7777 THEN 900 ELSE i % 50 END AS value, 's' || s AS series FROM range(20000) t(i), range(2) u(s)`,
  );
});
afterEach(() => engine.dispose());

it("groups aggregates by the other channels and skips subtotal rows", async () => {
  await engine.queryArrow(
    `CREATE TABLE report AS SELECT * FROM (VALUES ('A', 'web', 1, 0), ('A', 'web', 2, 0), ('B', 'app', 4, 0), ('B', NULL, 4, 1)) t("x", "sales ""channel""", amount, __report_grouping)`,
  );
  const { sql, channels } = buildChartQuery({
    table: "report",
    visualizationType: "line",
    encoding: { x: 'sales "channel"', y: "sum(amount)", color: "x" },
    detailRowsOnly: true,
  });
  expect(channels).toEqual(["x", "y", "color"]);
  expect(await query(sql)).toEqual([
    { x: "app", y: 4, color: "B" },
    { x: "web", y: 3, color: "A" },
  ]);
});

it.each([
  ["at", "date"],
  ["n", "number"],
] as const)(
  "thins a line along %s but keeps its ends and extremes",
  async (x, kind) => {
    const input: ChartQueryInput = {
      table: "readings",
      visualizationType: "line",
      encoding: { x, y: "value", color: "series" },
    };
    const all = await query(buildChartQuery(input).sql);
    const thinned = await query(buildThinnedChartQuery(input, kind, PIXELS)!);
    expect(all).toHaveLength(40_000);
    expect(thinned.length).toBeLessThanOrEqual((PIXELS + 1) * 4 * 2);
    // Every kept point is a real one, not a mix of two rows.
    const real = new Set(all.map((row) => JSON.stringify(row)));
    for (const { x: at, y, color } of thinned)
      expect(real).toContain(JSON.stringify({ x: at, y, color }));
    for (const series of ["s0", "s1"]) {
      const kept = thinned.filter((row) => row.color === series);
      const source = all.filter((row) => row.color === series);
      expect(kept[0]!.x).toEqual(source[0]!.x);
      expect(kept.at(-1)!.x).toEqual(source.at(-1)!.x);
      expect(kept.map((row) => row.y)).toContain(900);
    }
  },
);

it("thins a stacked area at the same x values in every series", async () => {
  const input: ChartQueryInput = {
    table: "readings",
    visualizationType: "areaY",
    encoding: { x: "at", y: "value", color: "series" },
  };
  const thinned = await query(buildThinnedChartQuery(input, "date", PIXELS)!);
  expect(thinned.length).toBeLessThanOrEqual((PIXELS + 1) * 4 * 2);
  const at = (series: string) =>
    thinned.filter((row) => row.color === series).map((row) => row.x);
  expect(at("s0")).toEqual(at("s1"));
  expect(Math.max(...thinned.map((row) => Number(row.y)))).toBe(900);
});
