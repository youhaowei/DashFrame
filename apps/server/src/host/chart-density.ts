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

/** Undefined when the frame or a column can't be read, or nothing limits it. */
export async function measureFrameDensity(
  ctx: HostContext,
  input: z.infer<typeof frameDensitySchema>,
): Promise<ChartDensity | undefined> {
  const { dataFrameId: id, x, y } = input;
  if (!(await frameIsOwned(ctx, id))) return undefined;
  const row = (await ctx.metadata.getDataFrame(id)) as {
    analysis: unknown;
    fieldIds: unknown;
    definitionId?: unknown;
  };
  const { physicalNamesById } = frameSchema(row.analysis, row.fieldIds);
  if (isAgentRead(ctx, input.audience)) {
    const access = await resolveFrameAccess(ctx, row, [x.column, y.column]);
    // The counts are distinct or non-null values of an axis, and counting rows
    // an agent's own filter picked would answer the filter.
    if (access.restrictedRows.length || access.restrictedColumns.size)
      return undefined;
  }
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
  return read?.value;
}
