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
};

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
  const active = new Map<
    string,
    { tableId: string; stop: () => Promise<void> }
  >();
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
    snapshot: ReturnType<typeof inspectRows>,
  ) {
    const frame = project(snapshot, b.columns, b.tableId);
    const result = await refreshEmbeddedTables(
      execute,
      { ...ctx, convexUpdate: { tableId: b.tableId, frame } },
      [b.tableId],
    );
    if (!result.refreshed) throw new Error("Publication failed");
    await status(
      id,
      snapshot.signature === b.signature || !snapshot.rows.length
        ? "live"
        : "review",
    );
  }
  function start(id: string, b: Binding) {
    const stop = watchQuery(
      b.query,
      allowed,
      (value) => publish(id, b, inspectRows(value)),
      () => status(id, "error"),
    );
    active.set(id, { tableId: b.tableId, stop });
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
      for (const [id, { tableId, stop }] of active) {
        if (!(await ctx.metadata.getDataTable(tableId))) {
          active.delete(id);
          await stop();
        }
      }
    },
    async close() {
      await Promise.all([...active.values()].map((item) => item.stop()));
      active.clear();
    },
    async handle(body: unknown) {
      const { selected, signature, ...query } = request.parse(body);
      const snapshot = await preview(query, allowed);
      if (!selected)
        return { columns: snapshot.columns, signature: snapshot.signature };
      if (
        signature !== snapshot.signature ||
        new Set(selected.map((c) => c.name.toLowerCase())).size !==
          selected.length ||
        selected.some(
          (c) =>
            !snapshot.columns.some(
              (s) => s.name === c.name && s.type === c.type,
            ),
        )
      )
        throw new Error("Review columns again");
      const id = crypto.randomUUID(),
        tableId = crypto.randomUUID();
      const b = { query, columns: selected, signature, tableId };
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
      start(id, b);
      return { tableId, name };
    },
  };
}
