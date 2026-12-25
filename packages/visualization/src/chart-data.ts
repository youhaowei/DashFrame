/**
 * Fetches the rows a chart draws. It knows nothing about drawing, so any
 * renderer can sit on top of it.
 */
import {
  buildChartQuery,
  buildThinnedChartQuery,
  type ChartChannel,
  type ChartQueryInput,
} from "@dashframe/engine";
import type { MosaicConnector } from "./VisualizationProvider";

export interface ChartData {
  length: number;
  columns: Partial<Record<ChartChannel, unknown[]>>;
}

export type ChartDataSource = (
  /** `pixels` is the plot's width; long lines and areas are thinned to it. */
  input: ChartQueryInput & { pixels: number },
) => Promise<ChartData>;

/** Lines and areas with more points than this are thinned. */
const CONNECTED_POINT_LIMIT = 5_000;
/** Widths round up to this, so resizing a chart mostly reuses its rows. */
const WIDTH_STEP = 128;
const CACHED_RESULTS = 100;

/** The part of a decoded Arrow table this reads. */
interface ArrowTable {
  numRows: number;
  getChild(name: string): { toArray(): ArrayLike<unknown> };
}

function xKind(values: unknown[] = []): "date" | "number" | undefined {
  const value = values.find((candidate) => candidate != null);
  if (value instanceof Date) return "date";
  return typeof value === "number" ? "number" : undefined;
}

export function createChartDataSource(
  connector: MosaicConnector,
): ChartDataSource {
  // A frame never changes, so the SQL text identifies its result.
  const results = new Map<string, Promise<ArrowTable>>();
  function run(sql: string): Promise<ArrowTable> {
    const cached = results.get(sql);
    const result =
      cached ??
      (connector.query({ type: "arrow", sql }) as Promise<ArrowTable>);
    if (!cached)
      result.catch(() => {
        // A newer request for the same rows may have taken its place.
        if (results.get(sql) === result) results.delete(sql);
      });
    results.delete(sql);
    results.set(sql, result);
    if (results.size > CACHED_RESULTS)
      results.delete(results.keys().next().value!);
    return result;
  }

  return async ({ pixels, ...input }) => {
    const { sql, channels } = buildChartQuery(input);
    const read = async (query: string): Promise<ChartData> => {
      const table = await run(query);
      return {
        length: table.numRows,
        columns: Object.fromEntries(
          channels.map((channel) => [
            channel,
            Array.from(table.getChild(channel).toArray()),
          ]),
        ),
      };
    };
    const type = input.visualizationType;
    if (type !== "line" && type !== "areaY") return read(sql);

    const start = await read(`${sql} LIMIT ${CONNECTED_POINT_LIMIT + 1}`);
    if (start.length <= CONNECTED_POINT_LIMIT) return start;
    const kind = xKind(start.columns.x);
    const width = Math.max(1, Math.ceil(pixels / WIDTH_STEP)) * WIDTH_STEP;
    return read((kind && buildThinnedChartQuery(input, kind, width)) ?? sql);
  };
}
