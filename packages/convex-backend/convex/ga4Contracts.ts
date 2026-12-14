import { validateMetric } from "./engine";
import type { Graph } from "./graph";
import type { ArtifactRow } from "./model";
import { parseStoredDataTableState } from "./tableCodec";
import type { ObjectValue } from "./values";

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
export async function guardDraftMeasures(graph: Graph) {
  const repair = ga4Repair((table, id) => graph.find(table, id));
  for (const { table, value } of await graph.changes()) {
    if (!value) continue;
    const patch = await repair(table, value);
    if (patch) graph.set(table, { ...value, ...patch });
  }
}
