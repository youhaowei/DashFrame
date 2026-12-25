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
  getFieldSensitivity,
  isFieldRestricted,
  type Field,
  type InsightFetchResult,
} from "@dashframe/types";
import { z } from "zod";

import type { HeldColumns } from "./data-fetch";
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

/** A source field an agent may not read, or `undefined` when untraceable. */
export type HeldField =
  | {
      tableId: string;
      fieldId: string;
      label: string;
      columnName: string;
      sensitivity: "unclassified" | "sensitive";
    }
  | undefined;

export interface FrameAccess {
  /** Result columns to withhold, each with the restricted fields behind it. */
  restrictedColumns: Map<string, HeldField[]>;
  /** Restricted fields that chose or ordered the rows. Any means no read. */
  restrictedRows: HeldField[];
}

const refSchema = z.object({ tableId: z.string(), fieldId: z.string() });
const lineageSchema = z.object({
  columns: z.array(z.object({ id: z.string(), sources: z.array(refSchema) })),
  rows: z.array(refSchema),
});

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
      restrictedColumns: new Map(columnIds.map((id) => [id, [undefined]])),
      restrictedRows: [undefined],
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
  const restricted = (sources: readonly SourceFieldRef[]): HeldField[] =>
    sources.flatMap(({ tableId, fieldId }): HeldField[] => {
      const table = tables.get(tableId);
      const field = (table?.fields as Field[] | null | undefined)?.find(
        ({ id }) => id === fieldId,
      );
      if (!table || !field) return [undefined];
      if (!isFieldRestricted(field)) return [];
      return [
        {
          tableId,
          fieldId,
          label: `${table.name}.${field.name}`,
          columnName: field.columnName ?? field.name,
          sensitivity:
            getFieldSensitivity(field) === "sensitive"
              ? "sensitive"
              : "unclassified",
        },
      ];
    });
  const byId = new Map(lineage.columns.map((column) => [column.id, column]));
  const restrictedColumns = new Map<string, HeldField[]>();
  for (const id of columnIds) {
    const column = byId.get(id);
    const held = column ? restricted(column.sources) : [undefined];
    if (held.length) restrictedColumns.set(id, held);
  }
  return { restrictedColumns, restrictedRows: restricted(lineage.rows) };
}

const MAX_NAMED = 12;

/**
 * Names columns, never values, and says what an agent can do about each: ask a
 * person about an undecided one, and do without one a person marked Sensitive.
 */
export function restrictionMessage(fields: Iterable<HeldField>): string {
  const all = [...fields];
  const held = [
    ...new Map(
      all.flatMap((field) =>
        field ? [[`${field.tableId}/${field.fieldId}`, field] as const] : [],
      ),
    ).values(),
  ];
  const listed = (group: typeof held) => {
    const names = group.slice(0, MAX_NAMED).map(({ label }) => label);
    const more = group.length - names.length;
    return [...names, ...(more > 0 ? [`and ${more} more`] : [])].join(", ");
  };
  const undecided = held.filter((field) => field.sensitivity !== "sensitive");
  const sensitive = held.filter((field) => field.sensitivity === "sensitive");
  const byTable = new Map<string, string[]>();
  for (const { tableId, fieldId } of undecided.slice(0, MAX_NAMED))
    byTable.set(tableId, [...(byTable.get(tableId) ?? []), fieldId]);
  return [
    undecided.length &&
      `Not marked Safe yet: ${listed(undecided)}. To ask a person to review ` +
        `them, call request_column_review with ${[...byTable]
          .map(
            ([tableId, fieldIds]) =>
              `tableId "${tableId}" and fieldIds ${JSON.stringify(fieldIds)}`,
          )
          .join(", then with ")}.`,
    sensitive.length &&
      `Marked Sensitive by a person: ${listed(sensitive)}. Leave them out of ` +
        "the query.",
    all.includes(undefined) &&
      "A column behind this result can no longer be traced. Run the query again.",
  ]
    .filter(Boolean)
    .join(" ");
}

type ReadyFrame = {
  dataFrameId: string;
  schema: ReadonlyArray<{ id: string }>;
};

async function frameAccess(ctx: HostContext, frame: ReadyFrame) {
  const row = await ctx.metadata.getDataFrame(frame.dataFrameId);
  return resolveFrameAccess(
    ctx,
    row ?? {},
    frame.schema.map(({ id }) => id),
  );
}

/**
 * The part of a ready or stale result an agent may see. The row counts go when
 * a restricted field chose the rows, and column names always stay.
 */
function agentFrameMetadata<T extends ReadyFrame>(
  frame: T,
  access: FrameAccess,
) {
  const held = [
    ...access.restrictedRows,
    ...[...access.restrictedColumns.values()].flat(),
  ];
  const { rowCount, totalRowCount, ...rest } = frame as T & {
    rowCount?: number;
    totalRowCount?: number;
  };
  return {
    ...rest,
    ...(access.restrictedRows.length ? {} : { rowCount, totalRowCount }),
    schema: frame.schema.map((column) =>
      access.restrictedColumns.has(column.id) || access.restrictedRows.length
        ? { ...column, restricted: true as const }
        : column,
    ),
    ...(held.length ? { withheld: restrictionMessage(held) } : {}),
  };
}

/**
 * Runs a query for an agent. When fields it may not read split or ordered the
 * rows, the query runs again without them, so the agent keeps the rest of its
 * answer. A held field that filtered, joined or ranked the rows can't be taken
 * out without changing the question, so that result stays withheld.
 */
export async function runForAgent(
  ctx: HostContext,
  run: (omit?: HeldColumns) => Promise<InsightFetchResult>,
) {
  const result = await run();
  if (result.status !== "ready") {
    const { lastSuccessful } = result;
    if (!lastSuccessful) return result;
    return {
      ...result,
      lastSuccessful: agentFrameMetadata(
        lastSuccessful,
        await frameAccess(ctx, lastSuccessful),
      ),
    };
  }
  const access = await frameAccess(ctx, result);
  if (access.restrictedRows.length) {
    const narrowed = await run({
      columnIds: [...access.restrictedColumns.keys()],
      names: access.restrictedRows.flatMap((field) =>
        field ? [field.columnName] : [],
      ),
    });
    if (narrowed.status === "ready") {
      const rest = await frameAccess(ctx, narrowed);
      // What is left is checked like any other result, and must show something.
      if (
        !rest.restrictedRows.length &&
        rest.restrictedColumns.size < narrowed.schema.length
      )
        return {
          ...agentFrameMetadata(narrowed, rest),
          leftOut: true as const,
          withheld:
            "This result was computed without the columns an agent may not " +
            "read, so its rows are not split or sorted by them. " +
            restrictionMessage([
              ...access.restrictedRows,
              ...[...rest.restrictedColumns.values()].flat(),
            ]),
        };
    }
  }
  return agentFrameMetadata(result, access);
}
