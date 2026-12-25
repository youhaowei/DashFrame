import { v, ConvexError } from "convex/values";
import { getFieldSensitivity, type Field } from "@dashframe/types";
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { find, principal, user } from "./store";
import { object, typed } from "./values";

/**
 * An agent asks a person to look at columns nobody has classified yet.
 *
 * A request never changes what agents may read. The person answers by setting
 * each column's sensitivity, so a request is waiting for as long as one of its
 * columns is unclassified, however that decision is made.
 */
const MAX_COLUMNS = 100;
const MAX_REASON = 300;
const MAX_WAITING = 100;

export const columnReviewArgs = {
  tableId: v.string(),
  fieldIds: v.array(v.string()),
  reason: v.string(),
};
type ColumnReviewInput = {
  tableId: string;
  fieldIds: string[];
  reason: string;
};
export const columnReviewResult = v.object({
  requestId: v.union(v.string(), v.null()),
  tableId: v.string(),
  dataSourceId: v.string(),
  status: v.union(v.literal("pending"), v.literal("nothing_to_review")),
  /** Columns now waiting for a person. */
  columns: v.array(v.object({ id: v.string(), name: v.string() })),
  /** Columns a person has already decided on, so nothing is asked. */
  notRequested: v.array(
    v.object({
      id: v.string(),
      name: v.string(),
      sensitivity: v.union(v.literal("cleared"), v.literal("sensitive")),
    }),
  ),
});
export type ColumnReviewResult = typeof columnReviewResult.type;

const tableFields = (table: Doc<"dataTables"> | null) =>
  (table?.fields ?? []) as unknown as Field[];

/** Every request with a column left to decide, oldest first. */
async function waitingReviews(ctx: QueryCtx, workspaceId: string) {
  const rows = await ctx.db
    .query("columnReviews")
    .withIndex("by_workspaceId", (q) => q.eq("workspaceId", workspaceId))
    .take(MAX_WAITING);
  const tables = new Map<string, Doc<"dataTables"> | null>();
  for (const { tableId } of rows)
    if (!tables.has(tableId))
      tables.set(
        tableId,
        (await find(
          ctx,
          workspaceId,
          "dataTables",
          tableId,
        )) as Doc<"dataTables"> | null,
      );
  return rows.map((row) => {
    const table = tables.get(row.tableId) ?? null;
    const fields = tableFields(table).filter(
      (field) =>
        row.fieldIds.includes(field.id) &&
        getFieldSensitivity(field) === "unclassified",
    );
    return { row, table, fields };
  });
}

export async function requestColumnReview(
  ctx: MutationCtx,
  workspaceId: string,
  input: ColumnReviewInput,
): Promise<ColumnReviewResult> {
  const reason = input.reason.trim();
  if (!reason || reason.length > MAX_REASON)
    throw new ConvexError(`reason must be 1 to ${MAX_REASON} characters`);
  const fieldIds = [...new Set(input.fieldIds)];
  if (!fieldIds.length || fieldIds.length > MAX_COLUMNS)
    throw new ConvexError(`fieldIds must name 1 to ${MAX_COLUMNS} columns`);
  const table = (await find(
    ctx,
    workspaceId,
    "dataTables",
    input.tableId,
  )) as Doc<"dataTables"> | null;
  if (!table) throw new ConvexError("Data table not found");
  const asked = fieldIds.map((id) => {
    const field = tableFields(table).find((candidate) => candidate.id === id);
    if (!field) throw new ConvexError(`No column ${id} in this data table`);
    return field;
  });
  const undecided = asked.filter(
    (field) => getFieldSensitivity(field) === "unclassified",
  );
  const result = (requestId: string | null): ColumnReviewResult => ({
    requestId,
    tableId: table.id,
    dataSourceId: table.dataSourceId!,
    status: requestId ? "pending" : "nothing_to_review",
    columns: undecided.map(({ id, name }) => ({ id, name })),
    notRequested: asked.flatMap((field) => {
      const sensitivity = getFieldSensitivity(field);
      return sensitivity === "unclassified"
        ? []
        : [{ id: field.id, name: field.name, sensitivity }];
    }),
  });
  if (!undecided.length) return result(null);

  let waiting = 0;
  let covering: string | undefined;
  for (const { row, fields } of await waitingReviews(ctx, workspaceId)) {
    if (!fields.length) {
      await ctx.db.delete(row._id);
      continue;
    }
    waiting++;
    if (
      row.tableId === table.id &&
      undecided.every(({ id }) => row.fieldIds.includes(id))
    )
      covering ??= row.requestId;
  }
  if (covering) return result(covering);
  if (waiting >= MAX_WAITING)
    throw new ConvexError("Too many column requests are waiting for a person");
  const requestId = crypto.randomUUID();
  await ctx.db.insert("columnReviews", {
    workspaceId,
    requestId,
    tableId: table.id,
    fieldIds: undecided.map(({ id }) => id),
    reason,
    createdAt: Date.now(),
  });
  return result(requestId);
}

/** For agents working inside the app, which act with the person's session. */
export const request = mutation({
  args: columnReviewArgs,
  returns: columnReviewResult,
  handler: async (ctx, args) =>
    requestColumnReview(ctx, (await principal(ctx)).workspaceId, args),
});

/** What waits for this person, one entry per table. */
export type WaitingColumnReview = {
  tableId: string;
  tableName: string;
  dataFrameId: string | null;
  fields: Field[];
  /** The agent's own words, each with the columns it asked for. */
  requests: { requestId: string; reason: string; fieldIds: string[] }[];
};
export const listWaiting = query({
  args: {},
  returns: typed<WaitingColumnReview[]>(v.array(object)),
  handler: async (ctx) => {
    const who = await principal(ctx);
    user(who);
    const byTable = new Map<string, WaitingColumnReview>();
    for (const { row, table, fields } of await waitingReviews(
      ctx,
      who.workspaceId,
    )) {
      if (!table || !fields.length) continue;
      const entry = byTable.get(table.id) ?? {
        tableId: table.id,
        tableName: table.name,
        dataFrameId: table.dataFrameId ?? null,
        fields: [],
        requests: [],
      };
      const known = new Set(entry.fields.map(({ id }) => id));
      entry.fields.push(...fields.filter(({ id }) => !known.has(id)));
      entry.requests.push({
        requestId: row.requestId,
        reason: row.reason,
        fieldIds: fields.map(({ id }) => id),
      });
      byTable.set(table.id, entry);
    }
    return [...byTable.values()];
  },
});
