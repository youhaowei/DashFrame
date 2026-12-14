import { createHash } from "node:crypto";
import {
  inspectRows,
  project,
  subscribe,
  watchQuery,
  type Column,
  type QueryConfig,
} from "@dashframe/connector-convex";
import { parseAllowedHosts } from "@dashframe/connector-rest/src/checked-address";
import { internal } from "@dashframe/convex-backend/api";
import type { InternalClient } from "@dashframe/convex-local";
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
        type: z.enum(["string", "number", "boolean"]),
      }),
    )
    .min(1)
    .optional(),
  signature: z.string().optional(),
});
type Binding = {
  query: QueryConfig;
  tableId: string;
  columns: Column[];
  signature: string;
  known?: string[];
};

const reviewRequest = request
  .pick({ selected: true, signature: true })
  .extend({ sourceId: z.uuid(), previous: z.string().optional() });
type Snapshot = ReturnType<typeof inspectRows>;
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
  const columns = snapshot.columns.map((column) => ({
    ...column,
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
async function preview(query: QueryConfig, allowed: ReadonlySet<string>) {
  let resolve!: (value: unknown) => void;
  let reject!: (reason: Error) => void;
  const result = new Promise<unknown>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  const close = await subscribe(query, allowed, resolve, () =>
    reject(new Error("Query failed")),
  );
  const timeout = setTimeout(() => reject(new Error("Timeout")), 15000);
  try {
    return inspectRows(await result);
  } finally {
    clearTimeout(timeout);
    await close();
  }
}

export function convexSources(
  client: InternalClient,
  workspaceId: string,
  ctx: HostContext,
) {
  const allowed = parseAllowedHosts(process.env.DASHFRAME_REST_ALLOWED_HOSTS);
  type Subscription = { tableId: string; task: ReturnType<typeof watchQuery> };
  const active = new Map<string, Subscription>();
  const retiring = new Set<Promise<void>>();
  const imports = new Set<Promise<unknown>>();
  const reviewing = new Set<string>();
  let closed = false;
  function retire(id: string, item: Subscription) {
    if (active.get(id) !== item) return;
    active.delete(id);
    item.task.unsubscribe();
    const done = item.task.join();
    retiring.add(done);
    done.finally(() => retiring.delete(done));
    return done;
  }
  const execute = createProductionFetchExecutor();
  async function status(id: string, syncStatus: string) {
    const source = await ctx.metadata.getDataSource(id);
    if (!source || source.config.syncStatus === syncStatus) return;
    await ctx.metadata.replaceDataSourceConfig({
      id,
      expectedRevision: source.revision,
      expectedConfig: source.config,
      config: { ...source.config, syncStatus },
    });
  }
  async function publish(
    id: string,
    b: Binding,
    snapshot: Snapshot,
    expectedBinding?: string,
  ) {
    const frame = project(snapshot, b.columns, b.tableId);
    const result = await refreshEmbeddedTables(
      execute,
      {
        ...ctx,
        convexUpdate: {
          tableId: b.tableId,
          frame,
          review: expectedBinding
            ? { expectedBinding, binding: JSON.stringify(b) }
            : undefined,
        },
      },
      [b.tableId],
    );
    if (!result.refreshed) throw new Error("Publication failed");
    if (expectedBinding) return;
    await status(
      id,
      snapshot.signature === b.signature || !snapshot.rows.length
        ? "live"
        : "review",
    );
  }
  function start(id: string, b: Binding) {
    if (closed || active.has(id)) return;
    const task = watchQuery(
      b.query,
      allowed,
      (value) => publish(id, b, inspectRows(value)),
      () => status(id, "error"),
    );
    active.set(id, { tableId: b.tableId, task });
  }
  async function saved(id: string) {
    const source = await ctx.metadata.getDataSource(id);
    const raw = source?.config.binding;
    if (
      source?.kind !== "convex" ||
      source.config.sourceBindingVersion !== "convex-v1" ||
      typeof raw !== "string"
    )
      throw new Error("Missing query");
    const binding: Binding = JSON.parse(raw);
    return { binding, raw };
  }
  async function review(body: z.infer<typeof reviewRequest>) {
    const { sourceId: id, selected, previous, signature } = body;
    const { binding, raw } = await saved(id);
    const snapshot = await preview(binding.query, allowed);
    if (!selected) return describeReview(binding, snapshot);
    if (closed || reviewing.has(id) || previous !== binding.signature)
      throw new Error("Review expired");
    const names = new Set(binding.columns.map((c) => c.name));
    const added = selected.filter((c) => !names.has(c.name));
    validateSelection(snapshot, added, signature);
    const columns = [...binding.columns, ...added];
    if (
      new Set(columns.map((c) => c.name.toLowerCase())).size !== columns.length
    )
      throw new Error("Duplicate fields");
    const next = reviewed(
      { ...binding, columns, signature: snapshot.signature },
      snapshot,
    );
    const item = active.get(id);
    if (!item) throw new Error("Subscription unavailable");
    reviewing.add(id);
    try {
      await retire(id, item);
      await publish(id, next, snapshot, raw);
      return { tableId: binding.tableId };
    } finally {
      reviewing.delete(id);
      if (
        !closed &&
        (await ctx.metadata.getDataTable(binding.tableId))?.dataSourceId === id
      )
        start(id, (await saved(id)).binding);
    }
  }
  async function handle(body: unknown) {
    if (closed) throw new Error("Project closed");
    const existing = reviewRequest.safeParse(body);
    if (existing.success) return review(existing.data);
    const { selected, signature, ...query } = request.parse(body);
    const snapshot = await preview(query, allowed);
    if (!selected)
      return { columns: snapshot.columns, signature: snapshot.signature };
    validateSelection(snapshot, selected, signature);
    if (!signature || closed) throw new Error("Review expired");
    const id = crypto.randomUUID(),
      tableId = crypto.randomUUID();
    const b = reviewed(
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
      binding: JSON.stringify(b),
      fields: JSON.parse(JSON.stringify(fields)),
    });
    try {
      await publish(id, b, snapshot);
    } catch {
      await status(id, "error");
    }
    if ((await ctx.metadata.getDataTable(tableId))?.dataSourceId === id)
      start(id, b);
    return { tableId, name };
  }
  return {
    async restore() {
      for (const { id, binding } of await client.query(
        internal.host.convexSources,
        { workspaceId },
      )) {
        const b: Binding = JSON.parse(binding);
        if ((await ctx.metadata.getDataTable(b.tableId))?.dataSourceId === id)
          start(id, b);
      }
    },
    async prune() {
      // This runs inside publication cleanup. Joining here would await ourselves.
      for (const [id, item] of active) {
        if (!(await ctx.metadata.getDataTable(item.tableId))) retire(id, item);
      }
    },
    async close() {
      closed = true;
      for (const [id, item] of active) retire(id, item);
      await Promise.allSettled([...imports, ...retiring]);
    },
    async handle(body: unknown) {
      const operation = handle(body);
      imports.add(operation);
      try {
        return await operation;
      } finally {
        imports.delete(operation);
      }
    },
  };
}
