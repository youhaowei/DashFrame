import { parseStoredDataTableState } from "./tableCodec";
import { storedInsightDefinitionSchema } from "./insightCodec";
import { parseStoredDashboardState } from "./dashboardCodec";
import {
  stable,
  clean,
  record,
  type Command,
  type Json,
  type ObjectValue,
} from "./values";
import type {
  PreviewDiff,
  PreviewDirectNode,
  PreviewDownstreamNode,
  PreviewIntent,
  DownstreamEdge,
  CommandRegistryPath,
  VisualizationType,
  UUID,
} from "@dashframe/types";
import { CHART_TYPE_METADATA, COMMAND_PATHS } from "@dashframe/types";
import {
  artifactKinds,
  artifactTables,
  type ArtifactRow,
  type ArtifactTable,
} from "./model";
import { execute } from "./engine";
import { previewOutdatedNotes, publicOutdatedNotes } from "./outdatedNotes";
import { ConvexError } from "convex/values";
import { Graph, graphKey, type Where } from "./graph";
export function redact(value: Json): Json {
  if (Array.isArray(value)) return value.map(redact);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([k, v]) =>
            k !== "apiKey" &&
            k !== "connectionString" &&
            !(typeof v === "string" && v.startsWith("secret:")),
        )
        .map(([k, v]) => [k, redact(v)]),
    );
  return value;
}
export function publicRow(table: ArtifactTable, row: ArtifactRow): ObjectValue {
  if (table === "dataTables")
    parseStoredDataTableState(row, `Data table ${row.id}`);
  if (table === "insights") storedInsightDefinitionSchema.parse(row.definition);
  if (table === "dashboards")
    parseStoredDashboardState(row, `Dashboard ${row.id}`);
  const base = {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  if (table === "dataSources")
    return clean({
      ...base,
      type: row.kind,
      config: {
        ...record(redact(row.config ?? {})),
        hasApiKey: !!row.config?.apiKey,
        hasConnectionString: !!row.config?.connectionString,
      },
    }) as ObjectValue;
  if (table === "dataTables")
    return clean({
      ...base,
      dataSourceId: row.dataSourceId,
      table: row.table,
      fields: row.fields ?? [],
      metrics: row.metrics ?? [],
      sourceSchema: row.sourceSchema ?? undefined,
      dataFrameId: row.dataFrameId ?? undefined,
      lastFetchedAt: row.lastFetchedAt ?? undefined,
      refreshRevision: row.refreshRevision ?? `legacy-${row.createdAt}`,
      origin: row.origin ?? undefined,
    }) as ObjectValue;
  if (table === "insights")
    return clean({
      ...base,
      ...row.definition,
      unfinishedChart: row.newChart && {
        reportId: row.newChart.reportId,
        chartId: row.newChart.chartId,
        revision: row.revision,
      },
    }) as ObjectValue;
  if (table === "visualizations")
    return clean({
      ...base,
      insightId: row.insightId,
      visualizationType: row.chartType,
      encoding: row.encoding,
      spec: row.options?.spec ?? {},
    }) as ObjectValue;
  if (table === "dashboards")
    return clean({
      ...base,
      description: row.description ?? undefined,
      items: row.layout ?? [],
      controls: row.controls ?? undefined,
      outdatedNotes: publicOutdatedNotes(row),
    }) as ObjectValue;
  return clean({
    ...base,
    storage: row.storage,
    fieldIds: row.fieldIds ?? [],
    primaryKey: row.primaryKey ?? undefined,
    insightId: row.insightId ?? undefined,
    sourceId: row.sourceId ?? undefined,
    definitionId: row.definitionId ?? undefined,
    rowCount: row.rowCount ?? undefined,
    columnCount: row.columnCount ?? undefined,
    analysis: row.analysis ?? undefined,
    lastRefreshedAt: row.lastRefreshedAt ?? undefined,
    currentInsightResult:
      row.analysis &&
      typeof row.analysis === "object" &&
      !Array.isArray(row.analysis)
        ? row.analysis.currentInsightResult === true
        : false,
  }) as ObjectValue;
}
const previewMetadataKeys = new Set(["id", "createdAt", "updatedAt"]);
function changedDefinition(
  table: ArtifactTable,
  before: ArtifactRow,
  after: ArtifactRow,
): ObjectValue {
  const prior = record(redact(publicRow(table, before)));
  const next = record(redact(publicRow(table, after)));
  const keys = new Set([...Object.keys(prior), ...Object.keys(next)]);
  return Object.fromEntries(
    [...keys].flatMap((key) => {
      if (
        previewMetadataKeys.has(key) ||
        stable(prior[key]) === stable(next[key])
      )
        return [];
      return [[key, key in next ? next[key]! : null]];
    }),
  );
}
export { findLateBound as lateBound } from "./lateBound";
export function signature(revision: number, commands: Command[]) {
  let hash = 2166136261;
  for (const c of stable(commands)) {
    hash ^= c.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return `${revision}:${(hash >>> 0).toString(16)}:${commands.length}`;
}

function quotedName(value: Json | undefined): string | null {
  return typeof value === "string" && value.length > 0 ? `"${value}"` : null;
}

function nestedName(value: Json | undefined): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return quotedName(value.name);
}

/** What an added report tile holds: a chart, a note, or (unknown) a tile. */
function addedTileNoun(item: Json | undefined): string {
  if (!item || typeof item !== "object" || Array.isArray(item)) return "tile";
  if (item.type === "visualization") return "chart";
  if (item.type === "markdown") return "note";
  return "tile";
}

/**
 * Deterministic, credential-free intent copy for detailed review. This
 * describes the typed command rather than exposing registry paths or
 * executing a preview.
 */
export function describeCommand(
  command: Command,
): Omit<PreviewIntent, "commandIndex"> {
  const args = record(command.args);
  const commandName =
    Object.entries(COMMAND_PATHS).find(
      ([, path]) => path === command.path,
    )?.[0] ?? "UpdateArtifact";
  const name = quotedName(args.name);
  const fieldName = nestedName(args.field);
  const metricName = nestedName(args.metric);
  const updatedFieldName = nestedName(args.updates);
  const addedTile = addedTileNoun(args.item);

  const summaryByPath: Record<CommandRegistryPath, string> = {
    getOrCreateDataSource: name
      ? `Use or create data source ${name}`
      : "Use or create data source",
    createDataSource: name
      ? `Create data source ${name}`
      : "Create data source",
    setDataSourceConfig: "Update data source settings",
    createDataTable: name ? `Add table ${name}` : "Add table",
    setDataTableSchema: "Update table schema",
    setDataTableOrigin: "Update table origin",
    refreshDataTableCmd: "Refresh table data",
    addField: fieldName ? `Add field ${fieldName}` : "Add field",
    updateField: updatedFieldName
      ? `Update field to ${updatedFieldName}`
      : "Update field",
    removeField: "Remove field",
    addMetric: metricName ? `Add metric ${metricName}` : "Add metric",
    updateMetric: updatedFieldName
      ? `Update metric to ${updatedFieldName}`
      : "Update metric",
    removeMetric: "Remove metric",
    getOrCreateInsightDraft: name
      ? `Use or create insight ${name}`
      : "Use or create insight",
    createInsightCmd: name ? `Create insight ${name}` : "Create insight",
    setInsightSource: "Change insight source",
    selectFields: "Update selected fields",
    setInsightMetrics: "Update metrics",
    setInsightFilter: "Update filters",
    setInsightSort: "Update sorting",
    setInsightReporting: "Update grouping and totals",
    setInsightRuntimeControls: "Update insight controls",
    addJoin: "Add join",
    updateJoin: "Update join",
    removeJoin: "Remove join",
    createVisualizationCmd: name ? `Create chart ${name}` : "Create chart",
    setChartType:
      typeof args.visualizationType === "string" &&
      args.visualizationType in CHART_TYPE_METADATA
        ? `Change chart type to ${CHART_TYPE_METADATA[args.visualizationType as VisualizationType].displayName}`
        : "Change chart type",
    setChartEncoding: "Update chart encoding",
    createDashboardCmd: name ? `Create dashboard ${name}` : "Create dashboard",
    addDashboardItemCmd: `Add ${addedTile} to dashboard`,
    updateDashboardItemCmd: "Update dashboard tile",
    setDashboardLayout: "Update dashboard layout",
    // Removal names only the tile's id, not what it holds.
    removeDashboardItemCmd: "Remove tile from dashboard",
    patchDashboardItemOverrideCmd: "Update dashboard tile settings",
    setDashboardControls: "Update dashboard controls",
    fanOutDashboardItemsCmd: "Repeat dashboard tile by value",
    renameNode: name ? `Rename to ${name}` : "Rename artifact",
    deleteNode: "Delete artifact",
  };

  return {
    command: commandName,
    summary:
      command.path in summaryByPath
        ? summaryByPath[command.path as CommandRegistryPath]
        : "Update artifact",
  };
}
function edge(
  from: ArtifactTable,
  id: string,
  to: ArtifactTable,
  row: ArtifactRow,
  linkedFrameId?: string | null,
): DownstreamEdge | null {
  if (from === "dataSources" && to === "dataTables" && row.dataSourceId === id)
    return "dataSource->dataTable";
  if ((from === "dataTables" || from === "insights") && to === "insights") {
    const def = row.definition ?? {},
      source =
        def.source &&
        typeof def.source === "object" &&
        !Array.isArray(def.source)
          ? def.source
          : null;
    if (source?.sourceId === id)
      return from === "insights" ? "insight->insight" : "dataTable->insight";
    if (
      from === "dataTables" &&
      Array.isArray(def.joins) &&
      def.joins.some(
        (j) =>
          j &&
          typeof j === "object" &&
          !Array.isArray(j) &&
          j.rightTableId === id,
      )
    )
      return "dataTable->insight";
  }
  if (to === "dataFrames" && from === "dataSources" && row.sourceId === id)
    return "dataSource->dataFrame";
  if (
    to === "dataFrames" &&
    from === "dataTables" &&
    (row.definitionId === id || row.id === linkedFrameId)
  )
    return "dataTable->dataFrame";
  if (from === "insights" && row.insightId === id && to === "dataFrames")
    return "insight->dataFrame";
  if (from === "insights" && row.insightId === id && to === "visualizations")
    return "insight->visualization";
  if (
    from === "visualizations" &&
    to === "dashboards" &&
    row.layout?.some(
      (i) => i.type === "visualization" && i.visualizationId === id,
    )
  )
    return "visualization->dashboard";
  if (row.parentArtifactId === id) return "parentArtifact";
  return null;
}
/**
 * Rows a downstream edge could originate from, as they stood before the
 * commands ran: a delete cascade must still report the rows it removes as
 * orphaned. Read through indexes where one exists. User-authored tables are
 * bounded scans (cached per graph); frames are reached through their owning
 * insight, source, table definition, direct table link, or parent artifact,
 * one batch per owner like the delete itself.
 */
async function neighbours(
  graph: Graph,
  from: { table: ArtifactTable; id: string },
): Promise<[ArtifactTable, ArtifactRow][]> {
  const out = new Map<string, [ArtifactTable, ArtifactRow]>();
  const add = async (table: ArtifactTable, where?: Where) => {
    const rows =
      table === "dataFrames" && where
        ? await graph.oldestFramesBaseline(where)
        : await graph.scanBaseline(table, where);
    for (const row of rows) out.set(graphKey(table, row.id), [table, row]);
  };
  for (const table of artifactTables)
    if (table === "dataFrames") {
      if (from.table === "insights") await add(table, { insightId: from.id });
      if (from.table === "dataSources") await add(table, { sourceId: from.id });
      if (from.table === "dataTables") {
        await add(table, { definitionId: from.id });
        const source = await graph.baseline("dataTables", from.id);
        if (source?.dataFrameId) {
          const linked = await graph.baseline("dataFrames", source.dataFrameId);
          if (linked) out.set(graphKey(table, linked.id), [table, linked]);
        }
      }
      await add(table, { parentArtifactId: from.id });
    } else await add(table);
  return [...out.values()];
}
export async function preview(
  graph: Graph,
  commands: Command[],
  workspaceId: string,
  now: number,
  host = false,
): Promise<PreviewDiff> {
  const direct = new Map<string, PreviewDirectNode>();
  let error: PreviewDiff["error"];
  const tables = new Set<string>();
  for (let index = 0; index < commands.length; index++) {
    const command = commands[index]!;
    // Snapshot the rows touched so far; the command's own reads and writes
    // are attributed against it below.
    const prior = graph.mark();
    try {
      const result = (
        await execute(graph, [command], workspaceId, now, { host })
      )[0]!.value;
      const a = record(command.args);
      let key = String(a.nodeId ?? a.dashboardId ?? a.id ?? "");
      const fixed: Record<string, ArtifactTable> = {
        getOrCreateDataSource: "dataSources",
        createDataSource: "dataSources",
        setDataSourceConfig: "dataSources",
        createDataTable: "dataTables",
        setDataTableSchema: "dataTables",
        setDataTableOrigin: "dataTables",
        refreshDataTableCmd: "dataTables",
        getOrCreateInsightDraft: "insights",
        createInsightCmd: "insights",
        setInsightSource: "insights",
        selectFields: "insights",
        setInsightMetrics: "insights",
        setInsightFilter: "insights",
        setInsightSort: "insights",
        setInsightReporting: "insights",
        setInsightRuntimeControls: "insights",
        addJoin: "insights",
        updateJoin: "insights",
        removeJoin: "insights",
        createVisualizationCmd: "visualizations",
        setChartType: "visualizations",
        setChartEncoding: "visualizations",
        createDashboardCmd: "dashboards",
        addDashboardItemCmd: "dashboards",
        updateDashboardItemCmd: "dashboards",
        setDashboardLayout: "dashboards",
        removeDashboardItemCmd: "dashboards",
        patchDashboardItemOverrideCmd: "dashboards",
        setDashboardControls: "dashboards",
        fanOutDashboardItemsCmd: "dashboards",
      };
      let target = fixed[command.path];
      if (result && typeof result === "object" && !Array.isArray(result)) {
        const resolved =
          result.target ?? result.renamed ?? result.deleted ?? result.kept;
        if (resolved) {
          const location = record(resolved);
          target = artifactTables.find(
            (t) => artifactKinds[t] === location.kind,
          )!;
          key = String(location.id);
        } else if (typeof result.id === "string") key = result.id;
      }
      if (!target)
        throw new Error(`Missing preview target for ${command.path}`);
      for (const change of graph.changesSince(prior)) tables.add(change.table);
      const mapKey = graphKey(target, key),
        base = (await graph.baseline(target, key)) ?? undefined,
        value = await graph.find(target, key),
        priorRow = prior.has(mapKey) ? (prior.get(mapKey) ?? undefined) : base,
        changed = stable(priorRow ?? null) !== stable(value ?? null);
      if (changed) tables.add(target);
      const existing = direct.get(mapKey);
      direct.set(mapKey, {
        nodeId: key as UUID,
        kind: artifactKinds[target],
        name: base?.name ?? value?.name ?? "Deleted artifact",
        change: !base
          ? "create"
          : changed || existing?.change === "update"
            ? "update"
            : "noop",
        intent: [
          ...(existing?.intent ?? []),
          { ...describeCommand(command), commandIndex: index },
        ],
        before: base ? record(redact(publicRow(target, base))) : null,
        proposedDefinition:
          !changed && existing?.change !== "update"
            ? {}
            : value
              ? !base
                ? record(redact(publicRow(target, value)))
                : {
                    ...existing?.proposedDefinition,
                    ...changedDefinition(target, priorRow!, value),
                  }
              : { deleted: true },
      });
    } catch (e) {
      // A workspace-size refusal is not a fault of this command: surface it
      // the way the whole-graph load did, rather than as a per-command error.
      if (e instanceof ConvexError) throw e;
      error = {
        commandIndex: index,
        message: e instanceof Error ? e.message : String(e),
      };
      break;
    }
  }
  // A later cascade can remove a node an earlier command kept, or take
  // tiles off a directly edited report. Reconcile against the final graph.
  for (const [mapKey, node] of direct) {
    const table = artifactTables.find((t) => artifactKinds[t] === node.kind)!;
    const value = await graph.find(table, node.nodeId);
    if (!value) {
      direct.set(mapKey, {
        ...node,
        change: node.change === "noop" ? "update" : node.change,
        proposedDefinition: { deleted: true },
      });
      continue;
    }
    if (node.kind !== "dashboard") continue;
    const base = await graph.baseline("dashboards", node.nodeId);
    const items = record(redact(publicRow("dashboards", value))).items!;
    const shown =
      "items" in node.proposedDefinition
        ? node.proposedDefinition.items
        : (base?.layout ?? []);
    if (stable(shown ?? null) === stable(items)) continue;
    direct.set(mapKey, {
      ...node,
      change: base ? "update" : node.change,
      proposedDefinition: { ...node.proposedDefinition, items },
    });
  }
  const downstream: PreviewDownstreamNode[] = [];
  for (const node of direct.values()) {
    if (node.change === "noop") continue;
    const start = artifactTables.find((t) => artifactKinds[t] === node.kind)!;
    const queue: { table: ArtifactTable; id: string }[] = [
      { table: start, id: node.nodeId },
    ];
    const visited = new Set<string>();
    while (queue.length) {
      const current = queue.shift()!;
      const linkedFrameId =
        current.table === "dataTables"
          ? (await graph.baseline("dataTables", current.id))?.dataFrameId
          : undefined;
      for (const [table, row] of await neighbours(graph, current)) {
        const e = edge(current.table, current.id, table, row, linkedFrameId),
          key = graphKey(table, row.id);
        if (!e || visited.has(key)) continue;
        visited.add(key);
        const directNode = direct.get(key);
        if (directNode) {
          // Changed direct nodes walk their own downstream edges. Unchanged
          // ones must still carry the upstream node's impact through them.
          if (directNode.change === "noop") queue.push({ table, id: row.id });
          continue;
        }
        // A deleted chart takes its tiles with it, so its reports are edited
        // by the same commands, not left pointing at a chart that is gone.
        const losesTiles =
          e === "visualization->dashboard" &&
          !(await graph.has("visualizations", current.id));
        downstream.push({
          nodeId: row.id as UUID,
          kind: artifactKinds[table],
          name: row.name,
          edge: e,
          via: { kind: node.kind, id: node.nodeId },
          flag: losesTiles
            ? "losesTiles"
            : node.proposedDefinition.deleted
              ? "orphaned"
              : table === "insights"
                ? "recompute"
                : "stale",
        });
        queue.push({ table, id: row.id });
      }
    }
  }
  const outdatedNotes = await previewOutdatedNotes(graph);
  return clean({
    mode: "preview",
    directNodes: [...direct.values()],
    affectedDownstream: downstream,
    tablesWritten: [...tables],
    ...(outdatedNotes.length ? { outdatedNotes } : {}),
    ...(error ? { error } : {}),
  });
}
