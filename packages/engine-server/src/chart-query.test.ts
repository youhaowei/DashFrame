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

it("keeps gaps in a thinned line", async () => {
  // One gap is full of empty rows, the other is a single one before no rows.
  await engine.queryArrow(
    `CREATE TABLE gaps AS SELECT i AS n, CASE WHEN i NOT BETWEEN 2000 AND 2999 AND i <> 4001 THEN i END AS value FROM range(5100) t(i) WHERE i NOT BETWEEN 4002 AND 4500`,
  );
  const thinned = await query(
    buildThinnedChartQuery(
      {
        table: "gaps",
        visualizationType: "line",
        encoding: { x: "n", y: "value" },
      },
      "number",
      PIXELS,
    )!,
  );
  const inFirstGap = (x: number) => x >= 2000 && x <= 2999;
  for (const { x, y } of thinned)
    expect(y).toBe(inFirstGap(Number(x)) || x === 4001 ? null : x);
  const kept = thinned.map((row) => Number(row.x));
  expect(kept.some(inFirstGap)).toBe(true);
  expect(kept).toContain(4001);
});

it.each([
  { seriesOrder: undefined, stacked: ["s0", "s1", "s2"] },
  { seriesOrder: ["s2"], stacked: ["s2", "s0", "s1"] },
])(
  "thins a stack ordered $stacked at the same x values in every series, keeping inner peaks",
  async ({ seriesOrder, stacked }) => {
    // The total stays flat, so the peak shows only on the inner edges.
    await engine.queryArrow(
      `CREATE TABLE stack AS SELECT i AS n, 's' || s AS series, CASE
        WHEN i = 201 THEN [80, 10, 10][s + 1]
        ELSE [30, 40, 30][s + 1] END AS value
      FROM range(3000) t(i), range(3) u(s)`,
    );
    const thinned = await query(
      buildThinnedChartQuery(
        {
          table: "stack",
          visualizationType: "areaY",
          encoding: { x: "n", y: "value", color: "series", seriesOrder },
        },
        "number",
        PIXELS,
      )!,
    );
    expect(thinned.length).toBeLessThan(3000);
    const at = (series: string) =>
      thinned.filter((row) => row.color === series).map((row) => row.x);
    expect(at("s0")).toEqual(at("s1"));
    expect(at("s0")).toEqual(at("s2"));
    expect(at("s0")).toContain(201);
    expect(thinned.slice(0, 3).map((row) => row.color)).toEqual(stacked);
  },
);
