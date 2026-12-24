/**
 * What an agent may read from a materialized frame.
 *
 * ONE RULE: a value is visible only when every source field behind it is marked
 * not sensitive (`isFieldRestricted` is the single test, so an unclassified
 * field counts as restricted). It applies to a column through the fields it was
 * computed from, and to a whole frame through the fields that chose or ordered
 * its rows: filtering on a hidden column and counting what is left reads that
 * column one guess at a time, and grouping by it counts its distinct values.
 *
 * Sensitivity is looked up at read time from the published table, so marking a
 * field takes effect on frames that already exist.
 */
import {
  isFieldRestricted,
  type Field,
  type InsightFetchResult,
} from "@dashframe/types";
import { z } from "zod";

import type { HostContext } from "./context";
import type { FrameLineage, SourceFieldRef } from "./data-fetch/lineage";

/** Set by the MCP tools, whose local principal is the same as the app's. */
export const audienceSchema = z.literal("agent").optional();
export type Audience = z.infer<typeof audienceSchema>;

/** Named credentials and OAuth grants belong to agents and other clients. */
export function isAgentRead(
  ctx: Pick<HostContext, "principal">,
  audience: Audience,
): boolean {
  return audience === "agent" || ctx.principal.kind !== "user";
}

export interface FrameAccess {
  /** Result columns to withhold, each with the restricted fields behind it. */
  restrictedColumns: Map<string, string[]>;
  /** Restricted fields that chose or ordered the rows. Any means no read. */
  restrictedRows: string[];
}

const refSchema = z.object({ tableId: z.string(), fieldId: z.string() });
const lineageSchema = z.object({
  columns: z.array(z.object({ id: z.string(), sources: z.array(refSchema) })),
  rows: z.array(refSchema),
});

const UNKNOWN_LABEL = "a column that can no longer be traced";

type FrameRow = { analysis?: unknown; definitionId?: unknown };

function frameLineage(
  row: FrameRow,
  columnIds: readonly string[],
): FrameLineage | undefined {
  const analysis = (row.analysis ?? {}) as {
    lineage?: unknown;
    definitionFingerprint?: unknown;
  };
  if (analysis.definitionFingerprint !== undefined) {
    const parsed = lineageSchema.safeParse(analysis.lineage);
    return parsed.success ? parsed.data : undefined;
  }
  // A table's own frame: each column is one field of that table.
  const tableId = row.definitionId;
  if (typeof tableId !== "string") return undefined;
  return {
    columns: columnIds.map((id) => ({
      id,
      sources: [{ tableId, fieldId: id }],
    })),
    rows: [],
  };
}

export async function resolveFrameAccess(
  ctx: Pick<HostContext, "metadata">,
  row: FrameRow,
  columnIds: readonly string[],
): Promise<FrameAccess> {
  const lineage = frameLineage(row, columnIds);
  if (!lineage)
    return {
      restrictedColumns: new Map(columnIds.map((id) => [id, [UNKNOWN_LABEL]])),
      restrictedRows: [UNKNOWN_LABEL],
    };
  const refs = [
    ...lineage.rows,
    ...lineage.columns.flatMap(({ sources }) => sources),
  ];
  const tables = new Map(
    await Promise.all(
      [...new Set(refs.map(({ tableId }) => tableId))].map(
        async (id) => [id, await ctx.metadata.getDataTable(id)] as const,
      ),
    ),
  );
  const restricted = (sources: readonly SourceFieldRef[]): string[] => [
    ...new Set(
      sources.flatMap(({ tableId, fieldId }) => {
        const table = tables.get(tableId);
        const field = (table?.fields as Field[] | null | undefined)?.find(
          ({ id }) => id === fieldId,
        );
        if (!table || !field) return [UNKNOWN_LABEL];
        return isFieldRestricted(field) ? [`${table.name}.${field.name}`] : [];
      }),
    ),
  ];
  const byId = new Map(lineage.columns.map((column) => [column.id, column]));
  const restrictedColumns = new Map<string, string[]>();
  for (const id of columnIds) {
    const column = byId.get(id);
    const names = column ? restricted(column.sources) : [UNKNOWN_LABEL];
    if (names.length) restrictedColumns.set(id, names);
  }
  return { restrictedColumns, restrictedRows: restricted(lineage.rows) };
}

const MAX_NAMED = 12;

/** Names columns, never values. */
export function restrictionMessage(names: Iterable<string>): string {
  const all = [...new Set(names)];
  const shown = all.slice(0, MAX_NAMED);
  const more = all.length - shown.length;
  if (more > 0) shown.push(`and ${more} more`);
  const listed = shown.join(", ");
  return (
    `Not marked Safe: ${listed}. Leave a column out of the query, or ask a ` +
    "person to mark it Safe on its data source page; a result that can no " +
    "longer be traced has to be run again."
  );
}

/**
 * The part of a ready or stale result an agent may see. The row count goes when
 * a restricted field chose the rows, and column names always stay.
 */
async function agentFrameMetadata<
  T extends { dataFrameId: string; schema: ReadonlyArray<{ id: string }> },
>(ctx: HostContext, frame: T) {
  const row = await ctx.metadata.getDataFrame(frame.dataFrameId);
  const access = await resolveFrameAccess(
    ctx,
    row ?? {},
    frame.schema.map(({ id }) => id),
  );
  const names = [
    ...access.restrictedRows,
    ...[...access.restrictedColumns.values()].flat(),
  ];
  const { rowCount, ...rest } = frame as T & { rowCount?: number };
  return {
    ...rest,
    ...(access.restrictedRows.length ? {} : { rowCount }),
    schema: frame.schema.map((column) =>
      access.restrictedColumns.has(column.id) || access.restrictedRows.length
        ? { ...column, restricted: true as const }
        : column,
    ),
    ...(names.length ? { withheld: restrictionMessage(names) } : {}),
  };
}

export async function agentFetchResult(
  ctx: HostContext,
  result: InsightFetchResult,
) {
  if (result.status === "ready") return agentFrameMetadata(ctx, result);
  if (!result.lastSuccessful) return result;
  return {
    ...result,
    lastSuccessful: await agentFrameMetadata(ctx, result.lastSuccessful),
  };
}
