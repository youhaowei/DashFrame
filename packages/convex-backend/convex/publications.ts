import { ConvexError, v } from "convex/values";
import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import type { Doc } from "./_generated/dataModel";
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { execute } from "./engine";
import { editKeys } from "./ga4Contracts";
import {
  Graph,
  graphKey,
  LIMIT,
  trackInsightSources,
  type Change,
} from "./graph";
import { artifactKinds, type ArtifactRow, type ArtifactTable } from "./model";
import { describeCommand, publicRow, redact } from "./preview";
import { revertPart } from "./publicationMerge";
import { publicationArtifact, publicationFields } from "./schema";
import { openGraph, persist, principal, user, type Principal } from "./store";
import {
  clean,
  record,
  stable,
  type Command,
  type Json,
  type ObjectValue,
} from "./values";

/** History rows one page returns; each carries the publish's whole step list. */
const HISTORY_PAGE = 50;
const AGENT_NAME_LENGTH = 80;

/** The name an agent connected with, bounded for display, or undefined. */
export function agentName(name: string | undefined): string | undefined {
  return (
    name
      ?.replace(/[\p{Cc}\p{Cf}]/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, AGENT_NAME_LENGTH) || undefined
  );
}

/** Who made a draft. Only drafts made in the app itself are a person's own. */
export function draftAuthor(
  row: Pick<Doc<"drafts">, "owner" | "channel" | "agent">,
): Doc<"publications">["author"] {
  const via = row.owner.startsWith("service:")
    ? ("service" as const)
    : (row.channel ?? ("app" as const));
  return {
    kind: via !== "app" || row.agent ? "agent" : "user",
    via,
    ...(row.agent ? { name: row.agent } : {}),
  };
}

/**
 * Where a table's rows are, not what the table is. A refresh moves these at
 * any time and old frames are reclaimed, so a record never holds them and an
 * undo never puts them back.
 */
const DATA_KEYS = ["dataFrameId", "lastFetchedAt", "refreshRevision"] as const;
function recorded(row: ArtifactRow | null): ArtifactRow | null {
  if (!row) return null;
  const value = { ...row };
  for (const key of DATA_KEYS) delete value[key];
  // Credentials are revoked and replaced outside of drafts, and a record must
  // not keep a retired secret reachable.
  if (value.config) value.config = record(redact(value.config));
  return clean(value);
}

type RecordedChange = Omit<Change, "table"> & { table: ArtifactTable };
type Artifact = typeof publicationArtifact.type;

function changeKind(change: RecordedChange): Artifact["change"] {
  if (!change.base) return "create";
  return change.value ? "update" : "delete";
}

/** The parts of a canonical diff a record keeps: definitions, never results. */
function recordable(diff: Change[]): RecordedChange[] {
  return diff.flatMap((change) => {
    if (change.table === "dataFrames") return [];
    const base = recorded(change.base),
      value = recorded(change.value);
    return base && value && !editKeys(base, value).length
      ? []
      : [{ ...change, base, value }];
  });
}

/**
 * Dashboards a change shows on: those it edits, and those holding a chart
 * whose own definition, insight, or table it edits. Reads are bounded and
 * never refuse, so a very large workspace can still publish; a dashboard past
 * the bound misses the entry, which stays in the project's history.
 */
async function dashboardsShowing(
  ctx: QueryCtx,
  workspaceId: string,
  changes: RecordedChange[],
): Promise<Set<string>> {
  const changed = (table: ArtifactTable) =>
    new Set(changes.filter((c) => c.table === table).map((c) => c.id));
  const dashboards = changed("dashboards"),
    charts = changed("visualizations"),
    sources = new Set([...changed("insights"), ...changed("dataTables")]);
  if (sources.size) {
    const insights = await ctx.db
      .query("insights")
      .withIndex("by_workspaceId_and_id", (q) =>
        q.eq("workspaceId", workspaceId),
      )
      .take(LIMIT);
    const reads = insights.map((insight) => {
      const ids = new Set<string>();
      trackInsightSources(ids, insight);
      return { id: insight.id, ids };
    });
    // Insights read insights, so follow the chain until nothing is added.
    for (let grew = true; grew;) {
      grew = false;
      for (const { id, ids } of reads)
        if (!sources.has(id) && [...ids].some((source) => sources.has(source)))
          grew = !!sources.add(id);
    }
    for (const { id } of reads)
      if (sources.has(id))
        for (const chart of await ctx.db
          .query("visualizations")
          .withIndex("by_workspaceId_and_insightId", (q) =>
            q.eq("workspaceId", workspaceId).eq("insightId", id),
          )
          .take(LIMIT))
          charts.add(chart.id);
  }
  if (charts.size)
    for (const dashboard of await ctx.db
      .query("dashboards")
      .withIndex("by_workspaceId_and_id", (q) =>
        q.eq("workspaceId", workspaceId),
      )
      .take(LIMIT))
      if (
        dashboard.layout?.some(
          (item) =>
            item.type === "visualization" &&
            charts.has(String(item.visualizationId)),
        )
      )
        dashboards.add(dashboard.id);
  return dashboards;
}

/** Write one publish (or undo) into the history. Call after `persist`. */
async function insertPublication(
  ctx: MutationCtx,
  who: Principal,
  changes: RecordedChange[],
  entry: Pick<
    Doc<"publications">,
    "action" | "author" | "title" | "intent" | "steps" | "undoOf"
  >,
): Promise<string> {
  const publicationId = crypto.randomUUID(),
    { workspaceId } = who;
  await ctx.db.insert("publications", {
    ...entry,
    workspaceId,
    publicationId,
    publishedAt: Date.now(),
    publishedBy: who.owner,
    artifacts: changes.map((change) => ({
      kind: artifactKinds[change.table],
      id: change.id,
      name: (change.value ?? change.base)!.name,
      change: changeKind(change),
    })),
  });
  for (const { table, id, base, value } of changes)
    await ctx.db.insert("publicationChanges", {
      workspaceId,
      publicationId,
      table,
      id,
      base,
      value,
    });
  for (const dashboardId of await dashboardsShowing(ctx, workspaceId, changes))
    await ctx.db.insert("publicationDashboards", {
      workspaceId,
      publicationId,
      dashboardId,
    });
  return publicationId;
}

/**
 * Persist a published draft's graph and record what it changed. The record is
 * built from the canonical diff, not the draft's staged one, so it holds
 * exactly what an undo has to take back.
 */
export async function persistPublication(
  ctx: MutationCtx,
  who: Principal,
  graph: Graph,
  row: Doc<"drafts">,
  commands: Command[],
  results: { value: Json }[],
) {
  const changes = recordable(await graph.changes());
  const tablesWritten = await persist(ctx, who.workspaceId, graph);
  const steps = commands.map((command, index) => {
    const args = record(command.args),
      result = results[index]?.value,
      target =
        args.nodeId ??
        args.dashboardId ??
        args.id ??
        (result && typeof result === "object" && !Array.isArray(result)
          ? result.id
          : undefined);
    return {
      summary: describeCommand(command).summary,
      ...(typeof target === "string" ? { artifactId: target } : {}),
    };
  });
  const publicationId = await insertPublication(ctx, who, changes, {
    action: "publish",
    author: draftAuthor(row),
    title: steps[0]!.summary,
    ...(row.intent ? { intent: row.intent } : {}),
    steps,
  });
  return { publicationId, tablesWritten };
}

// ── Undo ───────────────────────────────────────────────────────────────────

const blockedReason = v.union(
  /** Everything it made is gone and nothing it changed is left to put back. */
  v.literal("nothing"),
  /** It deleted a table or source, whose rows and credentials went with it. */
  v.literal("dataDeleted"),
  /** What it changed read from something deleted since. */
  v.literal("sourceDeleted"),
  /** A dashboard it made holds charts someone has not finished. */
  v.literal("unfinishedCharts"),
  /** Later edits build on it in a way that leaves no valid definition. */
  v.literal("dependedOn"),
);
const undoEffect = v.object({
  kind: publicationArtifact.fields.kind,
  id: v.string(),
  name: v.string(),
  effect: v.union(
    v.literal("remove"),
    v.literal("revert"),
    v.literal("restore"),
  ),
  /** Edited after the publish, by a person or a later publish. */
  editedSince: v.boolean(),
  /** What the undo drops from those later edits, in product words. */
  overwrites: v.array(v.string()),
  /** The removal also deletes imported rows, which nothing can bring back. */
  losesData: v.boolean(),
});
const undoReview = v.object({
  publicationId: v.string(),
  /** Pins the undo to what the person was shown. */
  signature: v.string(),
  blocked: v.union(blockedReason, v.null()),
  effects: v.array(undoEffect),
  /** Things the publish did not make that the undo also changes or breaks. */
  alsoAffected: v.array(
    v.object({
      kind: publicationArtifact.fields.kind,
      id: v.string(),
      name: v.string(),
      effect: v.union(
        v.literal("remove"),
        v.literal("losesTiles"),
        v.literal("breaks"),
      ),
      losesData: v.boolean(),
    }),
  ),
});
type UndoReview = typeof undoReview.type;

/** Product words for the part of an artifact a path points into. */
const PART_LABELS: Record<string, string> = {
  layout: "tiles",
  controls: "controls",
  chartType: "chart type",
  encoding: "chart fields",
  options: "chart appearance",
  selectedFields: "fields",
  sorts: "sorting",
  reporting: "grouping and totals",
  runtimeControls: "viewer controls",
  sourceSchema: "columns",
  config: "settings",
  origin: "source query",
  outdatedNotes: "note checks",
};
function partLabel(path: string[]): string {
  const key = path[0] === "definition" ? (path[1] ?? "definition") : path[0]!;
  return PART_LABELS[key] ?? key;
}

const BOOKKEEPING = new Set<string>([
  "workspaceId",
  "id",
  "revision",
  "createdAt",
  "updatedAt",
  "createdBy",
  "newChart",
  ...DATA_KEYS,
]);

function revertRow(
  base: ArtifactRow,
  value: ArtifactRow,
  current: ArtifactRow,
): { row: ArtifactRow; overwrites: string[] } {
  const overwrites = new Set<string>(),
    row = { ...current } as unknown as ObjectValue,
    parts = [base, value, current] as unknown as ObjectValue[];
  for (const key of new Set(parts.flatMap((part) => Object.keys(part)))) {
    if (BOOKKEEPING.has(key)) continue;
    const next = revertPart(
      parts[0]![key],
      parts[1]![key],
      parts[2]![key],
      [key],
      (path) => overwrites.add(partLabel(path)),
    );
    if (next === undefined) delete row[key];
    else row[key] = next;
  }
  return {
    row: row as unknown as ArtifactRow,
    overwrites: [...overwrites],
  };
}

type Find = (
  table: ArtifactTable,
  id: string,
) => Promise<ArtifactRow | null | undefined>;

/** Ids in a list of ids or of entries that carry one. */
function idsIn(list: unknown): string[] {
  return (Array.isArray(list) ? (list as Json[]) : []).flatMap((entry) => {
    const id =
      entry && typeof entry === "object" && !Array.isArray(entry)
        ? entry.id
        : entry;
    return typeof id === "string" ? [id] : [];
  });
}

/**
 * Reads the ids of the fields and metrics each table or insight offers to
 * whatever is built on it, following insights down to their tables. An insight
 * that selects nothing and measures nothing offers all it reads.
 */
function offeredBy(find: Find): (id: string) => Promise<Set<string>> {
  const known = new Map<string, Set<string>>();
  return async function offered(id) {
    const seen = known.get(id);
    if (seen) return seen;
    // Set before reading on, so a loop ends here.
    const out = new Set<string>();
    known.set(id, out);
    const insight = await find("insights", id);
    if (!insight) {
      const table = await find("dataTables", id);
      for (const key of [...idsIn(table?.fields), ...idsIn(table?.metrics)])
        out.add(key);
      return out;
    }
    const sources = new Set<string>();
    trackInsightSources(sources, insight);
    const available = new Set<string>();
    for (const source of sources)
      for (const key of await offered(source)) available.add(key);
    const selected = idsIn(insight.definition?.selectedFields),
      metrics = idsIn(insight.definition?.metrics);
    // A second join to one table offers its fields as `<id>_j1`.
    const readable = (key: string) =>
      available.has(key) || available.has(key.replace(/_j\d+$/, ""));
    for (const key of selected.length || metrics.length
      ? [...selected.filter(readable), ...metrics]
      : available)
      out.add(key);
    return out;
  };
}

/** What each table and insight offered before the undo and no longer does. */
async function withdrawnBy(graph: Graph): Promise<Map<string, Set<string>>> {
  const withdrawn = new Map<string, Set<string>>();
  const bases = new Map<string, ArtifactRow | null>(),
    ids = new Set<string>();
  for (const { table, id, base } of await graph.changes()) {
    bases.set(graphKey(table, id), base);
    if (table === "insights" || table === "dataTables") ids.add(id);
  }
  if (!ids.size) return withdrawn;
  for (const { id } of await graph.scan("insights")) ids.add(id);
  const after = offeredBy((table, id) => graph.find(table, id)),
    before = offeredBy(async (table, id) => {
      const key = graphKey(table, id);
      return bases.has(key) ? bases.get(key) : graph.find(table, id);
    });
  for (const id of ids) {
    const kept = await after(id),
      lost = [...(await before(id))].filter((key) => !kept.has(key));
    if (
      !(await graph.has("insights", id)) &&
      !(await graph.has("dataTables", id))
    )
      lost.push(id);
    if (lost.length) withdrawn.set(id, new Set(lost));
  }
  return withdrawn;
}

/**
 * Whether a person or a later publish edited a row. Marks on outdated notes
 * are left on it by the publish itself, so they are not an edit.
 */
const editedSince = (value: ArtifactRow | null, current: ArtifactRow) =>
  editKeys(value, recorded(current)).some((key) => key !== "outdatedNotes");

type Blocked = NonNullable<UndoReview["blocked"]>;
const REMOVAL_ORDER: ArtifactTable[] = [
  "dashboards",
  "visualizations",
  "insights",
  "dataTables",
  "dataSources",
];

/**
 * Apply the undo of `changes` to `graph` and say what it does. The review and
 * the undo itself both run this, so the person confirms the exact result.
 */
async function applyUndo(
  ctx: QueryCtx,
  who: Principal,
  graph: Graph,
  changes: RecordedChange[],
) {
  let blocked: Blocked | null = null;
  const effects: UndoReview["effects"] = [];
  const own = new Set(changes.map((c) => graphKey(c.table, c.id)));
  const removals: RecordedChange[] = [];
  const written: { table: ArtifactTable; id: string }[] = [];
  const effect = (
    { table, id }: RecordedChange,
    row: ArtifactRow,
    rest: Pick<UndoReview["effects"][number], "effect"> &
      Partial<UndoReview["effects"][number]>,
  ) =>
    effects.push({
      kind: artifactKinds[table],
      id,
      name: row.name,
      editedSince: false,
      overwrites: [],
      losesData: false,
      ...rest,
    });

  for (const change of changes) {
    const { table, id, base, value } = change,
      current = await graph.find(table, id);
    if (!base) {
      if (!current) continue;
      removals.push(change);
      effect(change, current, {
        effect: "remove",
        editedSince: editedSince(value, current),
        losesData: !!current.dataFrameId,
      });
    } else if (!value) {
      if (current) continue;
      if (table === "dataSources" || table === "dataTables") {
        blocked ??= "dataDeleted";
        continue;
      }
      graph.set(table, { ...clean(base), workspaceId: who.workspaceId });
      written.push({ table, id });
      effect(change, base, { effect: "restore" });
    } else if (current) {
      const { row, overwrites } = revertRow(base, value, current);
      if (!editKeys(current, row).length) continue;
      if (table === "dataTables") row.refreshRevision = crypto.randomUUID();
      // As when the settings were set: cached results of the source's tables
      // came from the settings being withdrawn.
      if (
        table === "dataSources" &&
        stable(row.config) !== stable(current.config)
      )
        for (const child of await graph.scan("dataTables", {
          dataSourceId: id,
        }))
          child.refreshRevision = crypto.randomUUID();
      graph.set(table, row);
      written.push({ table, id });
      effect(change, current, {
        effect: "revert",
        editedSince: editedSince(value, current),
        overwrites,
      });
    }
  }

  // The delete command already knows what a removal takes with it.
  removals.sort(
    (a, b) => REMOVAL_ORDER.indexOf(a.table) - REMOVAL_ORDER.indexOf(b.table),
  );
  for (const { table, id } of removals)
    if (await graph.has(table, id))
      await execute(
        graph,
        [{ path: "deleteNode", args: { id } }],
        who.workspaceId,
        Date.now(),
        { host: true },
      );
  for (const { table, id } of removals)
    if (
      table === "dashboards" &&
      (await ctx.db
        .query("insights")
        .withIndex("by_report_owner", (q) =>
          q
            .eq("workspaceId", who.workspaceId)
            .eq("newChart.reportId", id)
            .eq("newChart.owner", who.owner),
        )
        .first())
    )
      blocked ??= "unfinishedCharts";

  for (const { table, id } of written) {
    const row = await graph.find(table, id);
    if (!row) continue;
    blocked ??= await settleRow(graph, table, row);
  }

  const alsoAffected: UndoReview["alsoAffected"] = [];
  for (const { table, id, base, value } of await graph.changes()) {
    if (table === "dataFrames" || own.has(graphKey(table, id)) || !base)
      continue;
    // A table told to reload is not itself changed.
    if (value && !editKeys(recorded(base), recorded(value)).length) continue;
    alsoAffected.push({
      kind: artifactKinds[table],
      id,
      name: base.name,
      effect: value ? "losesTiles" : "remove",
      losesData: !value && !!base.dataFrameId,
    });
  }
  const withdrawn = await withdrawnBy(graph);
  if (withdrawn.size)
    for (const table of ["insights", "visualizations"] as const)
      for (const row of await graph.scan(table))
        if (readsWithdrawn(table, row, withdrawn))
          alsoAffected.push({
            kind: artifactKinds[table],
            id: row.id,
            name: row.name,
            effect: "breaks",
            losesData: false,
          });
  if (!effects.length) blocked ??= "nothing";
  return { blocked, effects, alsoAffected };
}

/** Whether a row still names something that what it reads no longer offers. */
function readsWithdrawn(
  table: "insights" | "visualizations",
  row: ArtifactRow,
  withdrawn: Map<string, Set<string>>,
): boolean {
  const owners = new Set<string>();
  if (table === "insights") trackInsightSources(owners, row);
  else owners.add(String(row.insightId));
  const text = stable([row.definition, row.encoding, row.insightId]);
  const names = (owner: string, id: string) =>
    text.includes(id) ||
    // Filters and sorts name a source's field by its result column.
    (owner !== row.id && text.includes(id.replaceAll("-", "_")));
  // An insight's own viewer controls can name a field it no longer selects.
  return [...owners, row.id].some((owner) =>
    [...(withdrawn.get(owner) ?? [])].some((id) => names(owner, id)),
  );
}

/** Fit a rewritten row to what still exists, or say why it cannot stand. */
async function settleRow(
  graph: Graph,
  table: ArtifactTable,
  row: ArtifactRow,
): Promise<Blocked | null> {
  if (table === "dashboards" && row.layout) {
    const layout: ObjectValue[] = [];
    for (const item of row.layout)
      if (
        item.type !== "visualization" ||
        (await graph.has("visualizations", String(item.visualizationId)))
      )
        layout.push(item);
    row.layout = layout;
  }
  if (
    table === "visualizations" &&
    !(await graph.has("insights", String(row.insightId)))
  )
    return "sourceDeleted";
  if (table === "insights") {
    const sources = new Set<string>();
    trackInsightSources(sources, row);
    for (const id of sources)
      if (
        !(await graph.has("dataTables", id)) &&
        !(await graph.has("insights", id))
      )
        return "sourceDeleted";
    // Something this insight reads again may have come to read it since. The
    // set grows as it is walked, so this follows the chain to its tables.
    for (const id of sources) {
      if (id === row.id) return "dependedOn";
      const source = await graph.find("insights", id);
      if (source) trackInsightSources(sources, source);
    }
  }
  try {
    publicRow(table, row);
  } catch {
    return "dependedOn";
  }
  return null;
}

async function publication(
  ctx: QueryCtx,
  who: Principal,
  publicationId: string,
) {
  user(who);
  const row = await ctx.db
    .query("publications")
    .withIndex("by_workspaceId_and_publicationId", (q) =>
      q.eq("workspaceId", who.workspaceId).eq("publicationId", publicationId),
    )
    .unique();
  if (!row) throw new ConvexError("Publish not found");
  // A restore puts the original publish back in force; that one is undone.
  if (row.undoneAt !== undefined || row.action === "restore")
    throw new ConvexError("Publish already undone");
  return row;
}

async function planUndo(
  ctx: QueryCtx,
  who: Principal,
  row: Doc<"publications">,
) {
  const changes = (
    await ctx.db
      .query("publicationChanges")
      .withIndex("by_workspaceId_and_publicationId", (q) =>
        q
          .eq("workspaceId", who.workspaceId)
          .eq("publicationId", row.publicationId),
      )
      .collect()
  ).map(({ table, id, base, value }) => ({
    table: table as ArtifactTable,
    id,
    base,
    value,
  }));
  const graph = openGraph(ctx, who);
  const outcome = await applyUndo(ctx, who, graph, changes);
  // Revisions cover edits that leave the described outcome the same.
  const revisions = (await graph.changes())
    .filter((change) => change.table !== "dataFrames")
    .map((change) => [change.table, change.id, change.base?.revision ?? 0])
    .sort((a, b) => stable(a).localeCompare(stable(b)));
  return {
    graph,
    review: {
      publicationId: row.publicationId,
      signature: hash(stable([outcome, revisions])),
      ...outcome,
    } satisfies UndoReview,
  };
}

function hash(text: string): string {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++)
    value = Math.imul(value ^ text.charCodeAt(i), 16777619);
  return (value >>> 0).toString(16);
}

/** What undoing one publish would do now, before anything is changed. */
export const reviewUndo = query({
  args: { publicationId: v.string() },
  returns: undoReview,
  handler: async (ctx, args) => {
    const who = await principal(ctx);
    const row = await publication(ctx, who, args.publicationId);
    return (await planUndo(ctx, who, row)).review;
  },
});

/** Undo one publish as it was reviewed, and record the undo itself. */
export const undoPublication = mutation({
  args: { publicationId: v.string(), expectedSignature: v.string() },
  returns: v.object({ publicationId: v.string() }),
  handler: async (ctx, args) => {
    const who = await principal(ctx);
    const row = await publication(ctx, who, args.publicationId);
    const { graph, review } = await planUndo(ctx, who, row);
    if (review.signature !== args.expectedSignature)
      throw new ConvexError("Undo changed since review");
    if (review.blocked) throw new ConvexError("Undo blocked");
    const changes = recordable(await graph.changes());
    await persist(ctx, who.workspaceId, graph);
    const restoring = row.action === "undo";
    const publicationId = await insertPublication(ctx, who, changes, {
      action: restoring ? "restore" : "undo",
      author: { kind: "user", via: "app" },
      title: row.title,
      ...(row.intent ? { intent: row.intent } : {}),
      steps: [],
      undoOf: row.publicationId,
    });
    await ctx.db.patch(row._id, { undoneAt: Date.now() });
    if (restoring && row.undoOf) {
      const original = await ctx.db
        .query("publications")
        .withIndex("by_workspaceId_and_publicationId", (q) =>
          q.eq("workspaceId", who.workspaceId).eq("publicationId", row.undoOf!),
        )
        .unique();
      if (original) await ctx.db.patch(original._id, { undoneAt: undefined });
    }
    return { publicationId };
  },
});

const { workspaceId: _workspaceId, ...historyFields } = publicationFields;
/**
 * Publishes, newest first, one page per call: the whole project's, or those
 * that show on one dashboard.
 */
export const listPublications = query({
  args: {
    dashboardId: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(v.object(historyFields)),
  handler: async (ctx, args) => {
    const who = await principal(ctx);
    user(who);
    const { workspaceId } = who,
      { dashboardId } = args,
      opts = {
        ...args.paginationOpts,
        numItems: Math.min(HISTORY_PAGE, args.paginationOpts.numItems),
      };
    const entry = ({
      _id,
      _creationTime,
      workspaceId: _,
      ...row
    }: Doc<"publications">) => row;
    if (dashboardId === undefined) {
      const result = await ctx.db
        .query("publications")
        .withIndex("by_workspaceId", (q) => q.eq("workspaceId", workspaceId))
        .order("desc")
        .paginate(opts);
      return { ...result, page: result.page.map(entry) };
    }
    const links = await ctx.db
      .query("publicationDashboards")
      .withIndex("by_workspaceId_and_dashboardId", (q) =>
        q.eq("workspaceId", workspaceId).eq("dashboardId", dashboardId),
      )
      .order("desc")
      .paginate(opts);
    const rows = await Promise.all(
      links.page.map((link) =>
        ctx.db
          .query("publications")
          .withIndex("by_workspaceId_and_publicationId", (q) =>
            q
              .eq("workspaceId", workspaceId)
              .eq("publicationId", link.publicationId),
          )
          .unique(),
      ),
    );
    return {
      ...links,
      page: rows.flatMap((row) => (row ? [entry(row)] : [])),
    };
  },
});
