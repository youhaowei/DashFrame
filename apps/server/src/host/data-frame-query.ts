/** Closed, bounded reads of project-owned materialized DataFrames. */
import { frameTableName, quoteIdentifier } from "@dashframe/engine";
import { arrowIpcToJsonRows } from "@dashframe/engine-server/arrow-data-path";
import { loadTableOnce } from "@dashframe/engine-server/load-table-once";
import type { UUID } from "@dashframe/types";
import { z } from "zod";

import { registerStoredFrame } from "./data-fetch/materializer";
import {
  isAgentRead,
  resolveFrameAccess,
  restrictionMessage,
  type HeldField,
  type Audience,
} from "./agent-access";
import type { HostContext } from "./context";

const MAX_PAGE_SIZE = 500;

const requestSchema = z.object({
  offset: z
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER)
    .optional()
    .default(0),
  limit: z.number().int().min(1).max(MAX_PAGE_SIZE).optional().default(100),
  sort: z
    .array(
      z.object({
        fieldId: z.string().min(1),
        direction: z.enum(["asc", "desc"]),
      }),
    )
    .max(5)
    .optional()
    .default([]),
});

export function frameSchema(analysis: unknown, fieldIds: unknown) {
  const ids = Array.isArray(fieldIds)
    ? fieldIds.filter((id): id is string => typeof id === "string")
    : [];
  const fields =
    typeof analysis === "object" &&
    analysis !== null &&
    Array.isArray((analysis as { schema?: unknown }).schema)
      ? (analysis as { schema: unknown[] }).schema.filter(
          (field): field is { id: string; name: string; type: string } =>
            typeof field === "object" &&
            field !== null &&
            typeof (field as { id?: unknown }).id === "string" &&
            typeof (field as { name?: unknown }).name === "string" &&
            typeof (field as { type?: unknown }).type === "string",
        )
      : [];
  const isResultFrame =
    typeof analysis === "object" &&
    analysis !== null &&
    typeof (analysis as { definitionFingerprint?: unknown })
      .definitionFingerprint === "string";
  // The persisted structural ids are the authority. Schema is presentation
  // metadata only, and a malformed row must never widen the ORDER BY surface.
  return {
    ids: new Set(ids),
    schema: fields.filter((field) => ids.includes(field.id)),
    physicalNamesById: new Map(
      fields
        .filter((field) => ids.includes(field.id))
        .map(
          (field) => [field.id, isResultFrame ? field.id : field.name] as const,
        ),
    ),
  };
}

export async function ensureRegistered(
  ctx: HostContext,
  id: UUID,
  name: string,
): Promise<void> {
  const runtime = ctx.dataPlaneRuntime;
  const storage = ctx.dataFrameStorage;
  // Every bound runtime can register: the engine interface is total.
  if (!runtime || !storage) throw new Error("TARGET_NOT_READY");
  if (!(await storage.exists(id))) throw new Error("FRAME_UNAVAILABLE");
  // A frame id always names the same bytes, so a loaded table never goes stale.
  await loadTableOnce(
    runtime,
    runtime.coalescingIdentity ?? runtime,
    name,
    () => registerStoredFrame(storage, runtime, name, id),
  );
}

export async function frameIsOwned(
  ctx: HostContext,
  id: UUID,
): Promise<boolean> {
  const row = (await ctx.metadata.getDataFrame(id)) as
    | { id: UUID; storage: unknown }
    | undefined;
  const storage = row?.storage as { type?: unknown; key?: unknown } | undefined;
  return !!row && storage?.type === "file" && storage.key === row.id;
}

/**
 * Classifies a failed registration. Registration crosses an async storage
 * boundary, so the frame can be revoked between the metadata read and the
 * bytes actually loading. That race is a missing frame, not an execution
 * fault: the sibling Arrow registration routes already answer it as "not
 * found", and letting it fall through to the caller's catch-all would make
 * two paths disagree about the same race. Ownership is re-checked only after
 * the failure, so the answer reflects settled state instead of opening
 * another check-then-act window.
 *
 * False when the frame is still owned and the fault is genuine.
 */
async function revokedDuringRegistration(
  ctx: HostContext,
  id: UUID,
  name: string,
): Promise<boolean> {
  const owned = await frameIsOwned(ctx, id);
  const exists = await ctx.dataFrameStorage!.exists(id);
  if (owned && exists) return false;
  // Best-effort, like the sibling routes: drop any table an earlier request
  // registered under this name so a revoked frame keeps no rows in the engine.
  // Cleanup must not change the classification — a disposed runtime rejects
  // here, and that cannot resurface as an execution failure when the frame is
  // simply gone.
  try {
    await ctx.dataPlaneRuntime?.unregisterTable(name);
  } catch {
    // Leave the stale table. There is no request-driven retry: this path runs
    // only for an already-revoked frame, and a later request for it returns
    // FRAME_NOT_FOUND at the metadata check above without reaching here.
    // HostResourceCleanup owns the durable retry, retaining its record until
    // the drop succeeds.
  }
  return true;
}

/** Loads a frame the project owns. False, with no table left, once it is gone. */
async function loadOwnedFrame(
  ctx: HostContext,
  id: UUID,
  name: string,
): Promise<boolean> {
  try {
    await ensureRegistered(ctx, id, name);
  } catch (error) {
    if (await revokedDuringRegistration(ctx, id, name)) return false;
    throw error;
  }
  if (await frameIsOwned(ctx, id)) return true;
  await ctx.dataPlaneRuntime?.unregisterTable(name);
  return false;
}

/**
 * Loads a frame and reads it, but only for as long as the project owns it.
 * Loading and reading both cross asynchronous boundaries where the frame can
 * be revoked, so ownership is checked after each, and a revoked frame leaves
 * no table behind. Undefined means the frame is gone.
 */
export async function readOwnedFrame<T>(
  ctx: HostContext,
  id: UUID,
  read: (table: string) => Promise<T>,
): Promise<{ value: T } | undefined> {
  const name = frameTableName(id);
  if (!(await loadOwnedFrame(ctx, id, name))) return undefined;
  let value: T;
  try {
    value = await read(name);
  } catch (error) {
    // Cleanup can drop a loaded table just before the read. Load it again and
    // retry once; a closed engine or any other failure surfaces unchanged.
    const runtime = ctx.dataPlaneRuntime!;
    if (!runtime.isReady() || runtime.hasTable(name)) throw error;
    if (!(await loadOwnedFrame(ctx, id, name))) return undefined;
    value = await read(name);
  }
  // Never return what was read unless the project still owns the frame.
  if (!(await frameIsOwned(ctx, id))) {
    await ctx.dataPlaneRuntime?.unregisterTable(name);
    return undefined;
  }
  return { value };
}

type StructuralSchema = ReturnType<typeof frameSchema>;

/**
 * Narrows an agent's page to the columns it may see. Restricted columns are
 * left out of the SELECT, so their values never leave the engine.
 */
async function agentProjection(
  ctx: HostContext,
  row: { analysis: unknown; definitionId?: unknown },
  { schema, physicalNamesById }: StructuralSchema,
  sort: ReadonlyArray<{ fieldId: string }>,
) {
  const { restrictedColumns, restrictedRows } = await resolveFrameAccess(
    ctx,
    row,
    schema.map(({ id }) => id),
  );
  const visible = schema.filter(({ id }) => !restrictedColumns.has(id));
  const held = [...restrictedColumns.values()].flat();
  const refuse = (code: string, reason: string, columns: HeldField[]) => ({
    failure: {
      status: "failed" as const,
      code,
      message: `${reason} ${restrictionMessage(columns)}`,
    },
  });
  if (restrictedRows.length)
    return refuse(
      "FRAME_RESTRICTED",
      "These rows were filtered, joined or sorted by columns an agent may not read.",
      restrictedRows,
    );
  if (!visible.length)
    return refuse(
      "FRAME_RESTRICTED",
      "An agent may not read any column of this DataFrame.",
      held,
    );
  // Row order would rank the hidden values.
  const heldSorts = sort.flatMap(
    ({ fieldId }) => restrictedColumns.get(fieldId) ?? [],
  );
  if (heldSorts.length)
    return refuse(
      "QUERY_SORT_NOT_ALLOWED",
      "An agent may not sort by a column it may not read.",
      heldSorts,
    );
  return {
    failure: undefined,
    select: visible
      .map(({ id }) => quoteIdentifier(physicalNamesById.get(id)!))
      .join(", "),
    schema: schema.map((column) =>
      restrictedColumns.has(column.id)
        ? { ...column, restricted: true as const }
        : column,
    ),
    withheld: held.length ? restrictionMessage(held) : undefined,
  };
}

export async function queryDataFrame(
  ctx: HostContext,
  input: {
    dataFrameId: string;
    offset?: unknown;
    limit?: unknown;
    sort?: unknown;
    audience?: Audience;
  },
) {
  z.string().uuid().parse(input.dataFrameId);
  const parsed = requestSchema.safeParse({
    offset: input.offset,
    limit: input.limit,
    sort: input.sort,
  });
  if (!parsed.success) {
    return {
      status: "failed" as const,
      code: "QUERY_INVALID_REQUEST",
      message: "The requested page or sort is invalid.",
    };
  }
  const row = (await ctx.metadata.getDataFrame(input.dataFrameId)) as
    | {
        id: UUID;
        storage: unknown;
        fieldIds: unknown;
        analysis: unknown;
        definitionId?: unknown;
        rowCount: number | null;
      }
    | undefined;
  const storage = row?.storage as { type?: unknown; key?: unknown } | undefined;
  if (!row || storage?.type !== "file" || storage.key !== row.id) {
    return {
      status: "failed" as const,
      code: "FRAME_NOT_FOUND",
      message: "The requested DataFrame is unavailable.",
    };
  }
  const structural = frameSchema(row.analysis, row.fieldIds);
  if (structural.ids.size === 0) {
    return {
      status: "failed" as const,
      code: "FRAME_SCHEMA_INVALID",
      message: "The requested DataFrame has no readable schema.",
    };
  }
  if (
    parsed.data.sort.some(
      (key) =>
        !structural.ids.has(key.fieldId) ||
        !structural.physicalNamesById.has(key.fieldId),
    )
  ) {
    return {
      status: "failed" as const,
      code: "QUERY_SORT_NOT_ALLOWED",
      message: "The requested sort field is not in this DataFrame schema.",
    };
  }
  const agent = isAgentRead(ctx, input.audience)
    ? await agentProjection(ctx, row, structural, parsed.data.sort)
    : undefined;
  if (agent?.failure) return agent.failure;
  try {
    const orderBy = parsed.data.sort.length
      ? ` ORDER BY ${parsed.data.sort
          .map(
            (key) =>
              `${quoteIdentifier(structural.physicalNamesById.get(key.fieldId)!)} ${key.direction.toUpperCase()}`,
          )
          .join(", ")}`
      : "";
    const read = await readOwnedFrame(ctx, row.id, (name) =>
      Promise.all([
        ctx.dataPlaneRuntime!.queryArrow(
          `SELECT ${agent?.select ?? "*"} FROM ${quoteIdentifier(name)}${orderBy} LIMIT ? OFFSET ?`,
          [parsed.data.limit, parsed.data.offset],
        ),
        ctx.dataPlaneRuntime!.queryArrow(
          `SELECT COUNT(*) AS "count" FROM ${quoteIdentifier(name)}`,
        ),
      ]),
    );
    if (!read) {
      return {
        status: "failed" as const,
        code: "FRAME_NOT_FOUND",
        message: "The requested DataFrame is unavailable.",
      };
    }
    const [pageArrow, countArrow] = read.value;
    const rows = arrowIpcToJsonRows(pageArrow);
    const count = arrowIpcToJsonRows(countArrow)[0]?.count;
    const totalCount =
      typeof count === "number" && Number.isFinite(count)
        ? count
        : (row.rowCount ?? 0);
    return {
      status: "ready" as const,
      schema: agent?.schema ?? structural.schema,
      rows,
      totalCount,
      page: {
        offset: parsed.data.offset,
        limit: parsed.data.limit,
        returned: rows.length,
      },
      ...(agent?.withheld ? { withheld: agent.withheld } : {}),
    };
  } catch {
    return {
      status: "failed" as const,
      code: "QUERY_EXECUTION_FAILED",
      message: "The requested DataFrame could not be read.",
    };
  }
}
