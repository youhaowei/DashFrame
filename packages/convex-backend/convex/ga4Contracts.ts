import { ConvexError } from "convex/values";
import { validateMetric } from "./engine";
import { Graph, graphKey, type Change } from "./graph";
import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import type { ArtifactRow, ArtifactTable } from "./model";
import { parseStoredDataTableState } from "./tableCodec";
import { stable, type ObjectValue } from "./values";

// Keep this map aligned with DIMENSION_SCOPES in connector-ga4/src/metadata.ts.
const GA4_FIELD_SCOPES = {
  date: "time",
  yearWeek: "time",
  sessionDefaultChannelGroup: "session",
} as const;
/** Whether a source is a GA4 source whose binding predates measure contracts. */
export function legacyGa4Source(
  source: ArtifactRow | null | undefined,
): boolean {
  const version = source?.config?.sourceBindingVersion;
  return (
    source?.kind === "googleAnalytics" &&
    (version === undefined || version === "v1" || version === "v2")
  );
}
export function repairedGa4Table(table: ArtifactRow) {
  let changed = false;
  const fields = (table.fields ?? []).map((field) => {
    const columnName = field.columnName;
    const scope =
      typeof columnName === "string"
        ? GA4_FIELD_SCOPES[columnName as keyof typeof GA4_FIELD_SCOPES]
        : undefined;
    if (field.scope !== undefined || scope === undefined) return field;
    changed = true;
    return { ...field, scope };
  });
  const metrics = (table.metrics ?? []).map((metric) => {
    if (
      metric.columnName !== "activeUsers" ||
      metric.aggregation !== "sum" ||
      metric.expression !== undefined ||
      metric.contract !== undefined
    )
      return metric;
    changed = true;
    return {
      ...metric,
      ...(metric.name === "Sum of Active users"
        ? { name: "Active users" }
        : {}),
      contract: { kind: "non-additive" },
    };
  });
  if (!changed) return undefined;
  try {
    parseStoredDataTableState(
      { ...table, fields, metrics },
      "GA4 measure repair",
    );
  } catch (error) {
    console.warn(`Skipped malformed GA4 table ${table.id}`, error);
    return undefined;
  }
  return { fields, metrics };
}
async function repairedGa4Definition(
  insight: ArtifactRow,
  ga4Table: (tableId: string) => Promise<boolean>,
): Promise<ObjectValue | undefined> {
  const definition = insight.definition;
  if (!definition || !Array.isArray(definition.metrics)) return undefined;
  let changed = false;
  const metrics: typeof definition.metrics = [];
  try {
    for (const value of definition.metrics) {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        metrics.push(value);
        continue;
      }
      const metric = value as ObjectValue;
      if (
        metric.columnName !== "activeUsers" ||
        metric.aggregation !== "sum" ||
        metric.expression !== undefined ||
        metric.contract !== undefined ||
        !(await ga4Table(String(metric.sourceTable)))
      ) {
        metrics.push(metric);
        continue;
      }
      const repaired = {
        ...metric,
        ...(metric.name === "Sum of Active users"
          ? { name: "Active users" }
          : {}),
        contract: { kind: "non-additive" },
      } satisfies ObjectValue;
      validateMetric(repaired, true);
      changed = true;
      metrics.push(repaired);
    }
  } catch (error) {
    console.warn(`Skipped malformed GA4 insight ${insight.id}`, error);
    return undefined;
  }
  return changed ? { ...definition, metrics } : undefined;
}

type Lookup = (
  table: "dataTables" | "dataSources",
  id: string,
) => Promise<ArtifactRow | null | undefined>;

// Each view owns its cache: a draft can shadow or delete a canonical dependency.
export function ga4Repair(lookup: Lookup) {
  const sources = new Map<string, boolean>();
  const tables = new Map<string, boolean>();
  async function eligibleSource(id?: string) {
    if (!id) return false;
    if (!sources.has(id))
      sources.set(id, legacyGa4Source(await lookup("dataSources", id)));
    return sources.get(id)!;
  }
  async function eligibleTable(id: string) {
    if (!tables.has(id))
      tables.set(
        id,
        await eligibleSource((await lookup("dataTables", id))?.dataSourceId),
      );
    return tables.get(id)!;
  }
  return async (table: string, row: ArtifactRow) => {
    if (table === "dataTables" && (await eligibleSource(row.dataSourceId)))
      return repairedGa4Table(row);
    if (table !== "insights") return undefined;
    const definition = await repairedGa4Definition(row, eligibleTable);
    return definition ? { definition } : undefined;
  };
}

// Publication and draft revision replay the original commands. Apply the
// same repair to their final graph without rewriting the reviewed log.
export async function guardDraftMeasures(
  graph: Graph,
  concurrent: Map<string, string[]>,
) {
  const repair = ga4Repair((table, id) => graph.find(table, id));
  for (const { table, id, base, value } of await graph.changes()) {
    // Previously normalized drafts may already have indistinguishable
    // snapshots. Also check what the original commands actually overwrite.
    const changed = concurrent.get(graphKey(table, id));
    if (
      changed?.length &&
      editKeys(base, value).some((key) => changed.includes(key))
    )
      throw new ConvexError("Draft conflicts with canonical changes");
    if (!value) continue;
    const patch = await repair(table, value);
    if (patch) graph.set(table, { ...value, ...patch });
  }
}

// Capture intent before adding guards. Two distinct original measures can
// normalize to exactly the same name and contract.
export function editKeys(base: ArtifactRow | null, value: ArtifactRow | null) {
  return Object.keys({ ...base, ...value }).filter(
    (key) =>
      key !== "revision" &&
      key !== "updatedAt" &&
      stable(base?.[key as keyof ArtifactRow]) !==
        stable(value?.[key as keyof ArtifactRow]),
  );
}

type Staged = Doc<"draftChanges">;
type DraftEdit = Change & { editedKeys?: string[] };

export function historicalGraph(
  ctx: QueryCtx,
  who: import("./store").Principal,
  changes: Staged[],
) {
  return new Graph(
    ctx,
    who.workspaceId,
    new Map(
      changes.map((c) => [graphKey(c.table as ArtifactTable, c.id), c.base]),
    ),
    who.owner,
  );
}

export async function stageMeasures(
  graph: Graph,
  prior: Staged[],
  replay: boolean,
) {
  const repair = ga4Repair((table, id) => graph.find(table, id));
  const byKey = new Map(
    prior.map((c) => [graphKey(c.table as ArtifactTable, c.id), c]),
  );
  const edits = new Map<string, DraftEdit>();
  // Ordinary rows retain the canonical diff semantics. For protected
  // overlays compare the commands with the state they actually ran on.
  const raw = await graph.changes();
  const tracked = (change: Change) =>
    byKey.get(graphKey(change.table, change.id))?.editedKeys;
  const delta = prior.some((c) => c.editedKeys)
    ? [
        ...raw.filter((change) => !tracked(change)),
        ...graph.changesSince(new Map()).filter(tracked),
      ]
    : raw;
  // Appends start from a guarded overlay. Carry its original edit set even
  // when the migrated value now coincides with canonical storage.
  if (!replay)
    for (const c of prior) {
      if (!c.editedKeys) continue;
      const table = c.table as ArtifactTable;
      edits.set(graphKey(table, c.id), {
        table,
        id: c.id,
        base: c.base,
        value: c.value,
        editedKeys: c.editedKeys,
      });
    }
  for (const change of delta) {
    const { table, id, value } = change;
    const key = graphKey(table, id);
    const previous = byKey.get(key);
    const base = previous ? previous.base : change.base;
    if (!base && !value) {
      edits.delete(key);
      continue;
    }
    const edit: DraftEdit = { table, id, base, value };
    if (value && (table === "insights" || table === "dataTables")) {
      const patch = await repair(table, value);
      if (patch || previous?.editedKeys) {
        const keys =
          !replay && previous
            ? (previous.editedKeys ?? editKeys(previous.base, previous.value))
            : [];
        edit.editedKeys = [
          ...new Set([
            ...keys,
            ...editKeys(previous?.editedKeys ? change.base : base, value),
          ]),
        ];
        edit.value = { ...value, ...patch };
      }
    }
    edits.set(key, edit);
  }
  return [...edits.values()];
}

// Only a receipt on this canonical row can authorize a projection of its
// original revision. A manual edit to the same result has no such receipt.
export function conflictBaseline(history: Graph) {
  const repair = ga4Repair((table, id) => history.baseline(table, id));
  return async (change: Staged, current: Doc<ArtifactTable>) => {
    const { base, table } = change;
    const proof = current.ga4Migration;
    if (
      !base ||
      !proof ||
      base.workspaceId !== current.workspaceId ||
      base.id !== current.id ||
      base.createdAt !== current.createdAt ||
      base.revision !== proof.fromRevision ||
      current.revision <= proof.fromRevision ||
      base.refreshRevision !== proof.previousToken
    )
      return base;
    const patch = await repair(table, base);
    if (!patch) return base;
    if (table === "insights" && proof.nextToken)
      return { ...base, ...patch, refreshRevision: proof.nextToken };
    return table === "dataTables" ? { ...base, ...patch } : base;
  };
}
