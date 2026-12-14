import { createHash } from "node:crypto";
import {
  firstResult,
  project,
  runQuery,
  type Column,
} from "@dashframe/connector-convex";
import { parseAllowedHosts } from "@dashframe/connector-rest/src/checked-address";
import { internal } from "@dashframe/convex-backend/api";
import type { InternalClient } from "@dashframe/convex-local";
import {
  dateChanges,
  supervise,
  type Binding,
  type Snapshot,
} from "./convex-supervisor";
import { z } from "zod";
import type { HostContext } from "./host/context";
import { refreshEmbeddedTables } from "./host/data-fetch/embed-refresh";
import { createProductionFetchExecutor } from "./host/data-fetch/production";

const request = z.strictObject({
  url: z.string(),
  path: z.string(),
  args: z.record(z.string(), z.json()),
  selected: z
    .array(
      z.object({
        name: z.string(),
        type: z.enum(["string", "number", "boolean", "date"]),
      }),
    )
    .min(1)
    .optional(),
  signature: z.string().optional(),
});
const reviewRequest = request
  .pick({ selected: true, signature: true })
  .extend({ sourceId: z.uuid(), previous: z.string().optional() });

function fingerprint(tableId: string, name: string) {
  return createHash("sha256").update(tableId).update(name).digest("base64url");
}
function reviewed(binding: Binding, snapshot: Snapshot) {
  return {
    ...binding,
    known: snapshot.columns.map((c) => fingerprint(binding.tableId, c.name)),
  };
}
function describeReview(binding: Binding, snapshot: Snapshot) {
  const known = new Set(binding.known);
  const current = new Map(binding.columns.map((c) => [c.name, c]));
  const changes = dateChanges(binding, snapshot);
  const columns = snapshot.columns.map((column) => ({
    ...column,
    type:
      changes.get(column.name) ?? current.get(column.name)?.type ?? column.type,
    ...(changes.has(column.name)
      ? { previousType: current.get(column.name)?.type }
      : {}),
    selected: current.has(column.name),
    isNew:
      !current.has(column.name) &&
      !known.has(fingerprint(binding.tableId, column.name)),
  }));
  const present = new Set(columns.map((c) => c.name));
  for (const column of binding.columns) {
    if (!present.has(column.name))
      columns.push({ ...column, sample: null, selected: true, isNew: false });
  }
  return {
    columns,
    signature: snapshot.signature,
    previous: binding.signature,
  };
}
function validateSelection(
  snapshot: Snapshot,
  selected: Column[],
  signature?: string,
) {
  if (
    signature !== snapshot.signature ||
    new Set(selected.map((c) => c.name.toLowerCase())).size !==
      selected.length ||
    selected.some(
      (c) =>
        !snapshot.columns.some((s) => s.name === c.name && s.type === c.type),
    )
  )
    throw new Error("Review columns again");
}

function applySelection(
  body: z.infer<typeof reviewRequest>,
  binding: Binding,
  snapshot: Snapshot,
) {
  if (!body.selected || body.previous !== binding.signature)
    throw new Error("Review expired");
  const names = new Set(binding.columns.map((column) => column.name));
  const added = body.selected.filter((column) => !names.has(column.name));
  validateSelection(snapshot, added, body.signature);
  const changes = dateChanges(binding, snapshot);
  const requested = new Map(body.selected.map((c) => [c.name, c.type]));
  const existing = binding.columns.map((column) => {
    const type = changes.get(column.name) ?? column.type;
    if (requested.get(column.name) !== type) throw new Error("Review expired");
    return { ...column, type };
  });
  const columns = [...existing, ...added];
  if (new Set(columns.map((c) => c.name.toLowerCase())).size !== columns.length)
    throw new Error("Duplicate fields");
  return reviewed(
    { ...binding, columns, signature: snapshot.signature },
    snapshot,
  );
}

async function readBinding(ctx: HostContext, id: string, tableId: string) {
  const table = await ctx.metadata.getDataTable(tableId);
  if (!table || table.dataSourceId !== id) return null;
  const source = await ctx.metadata.getDataSource(id);
  if (!source) return null;
  const raw = source.config.binding;
  if (
    source.kind !== "convex" ||
    source.config.sourceBindingVersion !== "convex-v1" ||
    typeof raw !== "string"
  )
    throw new Error("Missing query");
  const binding: Binding = JSON.parse(raw);
  if (binding.tableId !== tableId) throw new Error("Mismatched table");
  return binding;
}

export function convexSources(
  client: InternalClient,
  workspaceId: string,
  ctx: HostContext,
) {
  const allowed = parseAllowedHosts(process.env.DASHFRAME_REST_ALLOWED_HOSTS);
  const active = new Map<string, ReturnType<typeof supervise>>();
  const projectLifetime = new AbortController();
  const { signal } = projectLifetime;
  const execute = createProductionFetchExecutor();
  function register(id: string, b: Binding) {
    signal.throwIfAborted();
    const supervisor = supervise(b, {
      read: () => readBinding(ctx, id, b.tableId),
      stream: (query, lifetime, receive) =>
        runQuery(query, allowed, lifetime, receive),
      status: async (status) => {
        await client.mutation(internal.host.setConvexStatus, {
          workspaceId,
          id,
          status,
        });
      },
      removed: () => active.delete(id),
      publish: async (binding, snapshot, lifetime, previous) => {
        lifetime.throwIfAborted();
        const frame = project(snapshot, binding.columns, binding.tableId);
        const result = await refreshEmbeddedTables(
          execute,
          {
            ...ctx,
            requestSignal: lifetime,
            convexUpdate: {
              tableId: binding.tableId,
              frame,
              review: previous
                ? {
                    expectedBinding: JSON.stringify(previous),
                    binding: JSON.stringify(binding),
                  }
                : undefined,
            },
          },
          [binding.tableId],
        );
        if (!result.refreshed) throw new Error("Publication failed");
      },
    });
    active.set(id, supervisor);
    return supervisor;
  }
  async function review(body: z.infer<typeof reviewRequest>) {
    const source = active.get(body.sourceId);
    if (!source) throw new Error("Missing source");
    if (body.selected) {
      const tableId = source.current().binding.tableId;
      await source.apply((binding, snapshot) =>
        applySelection(body, binding, snapshot),
      );
      return { tableId };
    }
    const { binding, snapshot } = source.current();
    return describeReview(binding, snapshot);
  }
  async function handle(body: unknown) {
    signal.throwIfAborted();
    const existing = reviewRequest.safeParse(body);
    if (existing.success) return review(existing.data);
    const { selected, signature, ...query } = request.parse(body);
    const snapshot = await firstResult(query, allowed, signal);
    signal.throwIfAborted();
    if (!selected)
      return { columns: snapshot.columns, signature: snapshot.signature };
    validateSelection(snapshot, selected, signature);
    if (!signature) throw new Error("Review expired");
    const id = crypto.randomUUID(),
      tableId = crypto.randomUUID();
    const binding = reviewed(
      { query, columns: selected, signature, tableId },
      snapshot,
    );
    const { fields } = project(snapshot, selected, tableId);
    const name =
      typeof query.args.name === "string" && query.args.name.trim()
        ? query.args.name
        : query.path;
    await client.mutation(internal.host.addConvexSource, {
      workspaceId,
      id,
      tableId,
      name,
      binding: JSON.stringify(binding),
      fields: JSON.parse(JSON.stringify(fields)),
    });
    await register(id, binding).start(snapshot);
    signal.throwIfAborted();
    return { tableId, name };
  }
  function prune() {
    // Publication cleanup must never join its own queue. The periodic pass
    // also covers direct metadata commits that bypass the host publisher.
    for (const source of active.values()) source.reconcile();
  }
  const sweep = setInterval(prune, 30000);
  sweep.unref();
  return {
    async restore() {
      const sources = await client.query(internal.host.convexSources, {
        workspaceId,
      });
      await Promise.all(
        sources.map(({ id, binding }) =>
          register(id, JSON.parse(binding)).start(),
        ),
      );
    },
    prune,
    async close() {
      clearInterval(sweep);
      projectLifetime.abort();
      await Promise.all([...active.values()].map((source) => source.stop()));
      active.clear();
    },
    handle,
  };
}
