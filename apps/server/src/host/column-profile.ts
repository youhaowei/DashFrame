/**
 * Column statistics, computed from the stored frame when asked for. They are
 * never saved: a range or a sample can reveal a sensitive column, and frame
 * metadata is readable by agents. Computing them also covers every table
 * imported before profiles existed.
 */
import { profileColumns } from "@dashframe/engine";
import { arrowIpcToJsonRows } from "@dashframe/engine-server/arrow-data-path";
import {
  isFieldRestricted,
  type ColumnAnalysis,
  type ColumnType,
  type Field,
  type UUID,
} from "@dashframe/types";

import { requireUser, type HostContext } from "./context";
import { frameIsOwned, frameSchema, readOwnedFrame } from "./data-frame-query";

/**
 * Undefined when the frame can't be read. With `countsOnlyFor`, only those
 * fields are scanned, and only their values are counted.
 */
async function profileFrame(
  ctx: HostContext,
  id: UUID,
  countsOnlyFor?: ReadonlySet<string>,
): Promise<{ rowCount?: number; columns: ColumnAnalysis[] } | undefined> {
  if (!(await frameIsOwned(ctx, id))) return undefined;
  const row = (await ctx.metadata.getDataFrame(id)) as {
    analysis: unknown;
    fieldIds: unknown;
    rowCount?: number | null;
  };
  const { schema, physicalNamesById } = frameSchema(row.analysis, row.fieldIds);
  const columns = schema
    .filter((field) => countsOnlyFor?.has(field.id) ?? true)
    .map((field) => ({
      fieldId: field.id,
      name: physicalNamesById.get(field.id)!,
      // An "unknown" column is counted without a range or samples.
      type: countsOnlyFor ? "unknown" : (field.type as ColumnType),
    }));
  const rowCount = row.rowCount ?? undefined;
  if (columns.length === 0) return { rowCount, columns: [] };
  const read = await readOwnedFrame(ctx, id, (table) =>
    profileColumns({ table, columns }, async (sql) =>
      arrowIpcToJsonRows(
        await ctx.dataPlaneRuntime!.queryArrow(sql, [], ctx.requestSignal),
      ),
    ),
  );
  return read && { rowCount, columns: read.value };
}

/** The full profile, ranges and samples included: for the person only. */
export async function profileDataFrame(
  ctx: HostContext,
  input: { dataFrameId: string },
): Promise<{ columns: ColumnAnalysis[] }> {
  requireUser(ctx);
  const profile = await profileFrame(ctx, input.dataFrameId as UUID);
  if (!profile) throw new Error("FRAME_NOT_FOUND");
  return { columns: profile.columns };
}

export interface TableColumnCounts {
  rowCount?: number;
  /** Cleared columns only; a restricted column is left out. */
  columns: { fieldId: string; nullCount: number; distinctCount: number }[];
}

/**
 * What an agent may know about a table's columns: how many values are empty
 * and distinct, for cleared columns only. Ranges and samples never leave here.
 */
export async function countTableColumns(
  ctx: HostContext,
  input: { dataTableId: string },
): Promise<TableColumnCounts | null> {
  const table = (await ctx.metadata.getDataTable(input.dataTableId)) as
    | { dataFrameId?: UUID | null; fields: Field[] }
    | undefined;
  if (!table?.dataFrameId) return null;
  const cleared = new Set<string>(
    table.fields
      .filter((field) => !isFieldRestricted(field))
      .map((field) => field.id),
  );
  const profile = await profileFrame(ctx, table.dataFrameId, cleared);
  if (!profile) return null;
  return {
    ...(profile.rowCount === undefined ? {} : { rowCount: profile.rowCount }),
    columns: profile.columns.map((column) => ({
      fieldId: column.fieldId!,
      nullCount: column.nullCount,
      distinctCount: column.cardinality,
    })),
  };
}
