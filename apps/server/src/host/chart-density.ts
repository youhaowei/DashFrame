/** Counts the marks a chart would draw from a project-owned result frame. */
import {
  applyDateTransformToSql,
  measureChartDensity,
  quoteIdentifier,
  type ChartDensity,
} from "@dashframe/engine";
import { arrowIpcToJsonRows } from "@dashframe/engine-server/arrow-data-path";
import {
  CHART_TYPE_METADATA,
  type UUID,
  type VisualizationType,
} from "@dashframe/types";
import { z } from "zod";

import {
  audienceSchema,
  isAgentRead,
  resolveFrameAccess,
} from "./agent-access";
import type { HostContext } from "./context";
import { dateTransformSchema } from "./data-fetch";
import { frameIsOwned, frameSchema, readOwnedFrame } from "./data-frame-query";

const axisSchema = z
  .object({
    column: z.string().min(1),
    transform: dateTransformSchema.optional(),
  })
  .strict();

export const frameDensitySchema = z
  .object({
    dataFrameId: z.string().uuid(),
    visualizationType: z.enum(
      Object.keys(CHART_TYPE_METADATA) as [
        VisualizationType,
        ...VisualizationType[],
      ],
    ),
    x: axisSchema,
    y: axisSchema,
    audience: audienceSchema,
  })
  .strict();

/** An agent gets the counts, but not the span of a date column it may not read. */
export type FrameDensity = Omit<ChartDensity, "dates"> & {
  dates?: Pick<NonNullable<ChartDensity["dates"]>, "counts"> &
    Partial<NonNullable<ChartDensity["dates"]>>;
};

/** Undefined when the frame or a column can't be read, or nothing limits it. */
export async function measureFrameDensity(
  ctx: HostContext,
  input: z.infer<typeof frameDensitySchema>,
): Promise<FrameDensity | undefined> {
  const { dataFrameId: id, x, y } = input;
  if (!(await frameIsOwned(ctx, id))) return undefined;
  const row = (await ctx.metadata.getDataFrame(id)) as {
    analysis: unknown;
    fieldIds: unknown;
    definitionId?: unknown;
  };
  const { physicalNamesById } = frameSchema(row.analysis, row.fieldIds);
  const access = isAgentRead(ctx, input.audience)
    ? await resolveFrameAccess(ctx, row, [x.column, y.column])
    : undefined;
  // Counting rows an agent's own filter picked would answer the filter.
  if (access?.restrictedRows.length) return undefined;
  const expression = ({ column, transform }: typeof x) => {
    const name = physicalNamesById.get(column);
    if (name === undefined) return undefined;
    return transform
      ? applyDateTransformToSql(name, transform)
      : quoteIdentifier(name);
  };
  const xSql = expression(x);
  const ySql = expression(y);
  if (!xSql || !ySql) return undefined;

  const read = await readOwnedFrame(ctx, id as UUID, (table) =>
    measureChartDensity(
      {
        table,
        visualizationType: input.visualizationType,
        x: xSql,
        y: ySql,
      },
      async (sql) =>
        arrowIpcToJsonRows(await ctx.dataPlaneRuntime!.queryArrow(sql)),
    ),
  );
  const density = read?.value;
  if (!density?.dates || !access?.restrictedColumns.size) return density;
  return { ...density, dates: { counts: density.dates.counts } };
}
