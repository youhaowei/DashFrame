import {
  stable,
  clean,
  record,
  type Json,
  type ObjectValue,
  type Command,
} from "./values";
import {
  COMMAND_PATHS,
  ENCODING_VALUE_CHANNELS,
  AGGREGATIONS,
  isUnmodifiedDraft,
  isMeasureContract,
  isMeasureExpression,
  measureContractProblem,
  runtimeFilterValueProblem,
  normalizeVisualizationEncoding,
  validateVisualizationEncoding,
  type VisualizationEncoding,
} from "@dashframe/types";
import {
  artifactTables,
  artifactKinds,
  type ArtifactRow,
  type ArtifactTable,
} from "./model";
import { parseStoredDataTableState, parseTableOrigin } from "./tableCodec";
import { parseStoredDashboardState } from "./dashboardCodec";
import {
  storedInsightDefinitionSchema,
  runtimeControlsSchema,
  reportingSchema,
} from "./insightCodec";
import type { Graph, Where } from "./graph";
function str(value: Json | undefined, label: string): string {
  if (typeof value !== "string" || !value)
    throw new Error(`${label} must be a non-empty string`);
  return value;
}
function array(value: Json | undefined, label: string): Json[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value;
}
function objects(value: Json | undefined, label: string): ObjectValue[] {
  return array(value, label).map(record);
}
function validatePivotValues(sort: ObjectValue): void {
  if (sort.pivotValues === undefined) return;
  const values = objects(sort.pivotValues, "pivotValues");
  if (!values.length || values.length > 16)
    throw new Error("pivotValues must contain between 1 and 16 values");
  const fields = new Set<string>();
  for (const entry of values) {
    const fieldId = str(entry.fieldId, "pivotValues.fieldId");
    if (fields.has(fieldId))
      throw new Error("pivotValues fieldIds must be unique");
    fields.add(fieldId);
    const value = entry.value;
    if (
      value !== null &&
      typeof value !== "string" &&
      typeof value !== "number" &&
      typeof value !== "boolean"
    )
      throw new Error("pivotValues values must be scalar");
    if (typeof value === "number" && !Number.isFinite(value))
      throw new Error("pivotValues values must be finite");
  }
}
function metricColumnAlias(metric: ObjectValue): string {
  return `metric_${str(metric.id, "metric.id").replaceAll("-", "_")}`;
}
function exactPivotTuple(sort: ObjectValue, pivotFields: Json[]): boolean {
  if (sort.pivotValues === undefined || !pivotFields.length) return false;
  const tupleIds = objects(sort.pivotValues, "pivotValues").map((entry) =>
    str(entry.fieldId, "pivotValues.fieldId"),
  );
  return (
    new Set(pivotFields).size === pivotFields.length &&
    tupleIds.length === pivotFields.length &&
    pivotFields.every((fieldId) => tupleIds.includes(fieldId as string))
  );
}
function validatePivotSortDefinition(def: ObjectValue): void {
  const selectedIds = new Set(array(def.selectedFields, "selectedFields"));
  const metricColumns = new Set(
    objects(def.metrics, "metrics").map(metricColumnAlias),
  );
  const pivotFields = def.reporting
    ? array(record(def.reporting).pivotFields ?? [], "pivotFields")
    : [];
  for (const sort of objects(def.sorts ?? [], "sorts")) {
    validatePivotValues(sort);
    if (sort.pivotValues === undefined) continue;
    if (!metricColumns.has(str(sort.field, "sort field")))
      throw new Error("Pivot sort field must be a canonical report measure");
    if (
      !exactPivotTuple(sort, pivotFields) ||
      pivotFields.some((fieldId) => !selectedIds.has(fieldId))
    )
      throw new Error(
        "Pivot sort values must exactly match selected report pivot dimensions",
      );
  }
}
function id(value: Json | undefined, label = "id"): string {
  const s = str(value, label);
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
  )
    throw new Error(`${label} must be a UUID`);
  return s;
}
function definition(row: ArtifactRow): ObjectValue {
  return clean(
    storedInsightDefinitionSchema.parse(row.definition),
  ) as unknown as ObjectValue;
}
async function requireSource(
  graph: Graph,
  source: ObjectValue,
  current?: string,
) {
  const type = str(source.sourceType, "sourceType");
  if (type !== "insight" && type !== "dataTable")
    throw new Error("Invalid source type");
  let row = await graph.get(
    type === "insight" ? "insights" : "dataTables",
    id(source.sourceId, "sourceId"),
  );
  const seen = new Set<string>(current ? [current] : []);
  while (type === "insight") {
    if (seen.has(row.id))
      throw new Error("Insight source would create a cycle");
    seen.add(row.id);
    const next = record(definition(row).source);
    if (next.sourceType !== "insight") break;
    row = await graph.get("insights", str(next.sourceId, "sourceId"));
  }
}
/** Reads a row, and throws when it is missing. */
type Reader = Pick<Graph, "get">;
async function outputFields(
  graph: Reader,
  source: ObjectValue,
  seen = new Set<string>(),
): Promise<ObjectValue[]> {
  const key = str(source.sourceId, "sourceId");
  if (source.sourceType === "dataTable")
    return (await graph.get("dataTables", key)).fields ?? [];
  if (seen.has(key)) throw new Error("Insight source cycle");
  seen.add(key);
  const def = definition(await graph.get("insights", key));
  const fields = await availableFields(graph, def, seen);
  const selected = array(def.selectedFields, "selectedFields");
  const metrics = objects(def.metrics, "metrics");
  return [
    ...fields
      .filter((f) =>
        selected.length ? selected.includes(f.id!) : metrics.length === 0,
      )
      .map((f) => ({
        ...f,
        tableId: key,
        columnName: `field_${str(f.id, "field.id").replaceAll("-", "_")}`,
      })),
    ...metrics.map((m) => ({
      id: m.id!,
      name: m.name!,
      tableId: key,
      columnName: `metric_${str(m.id, "metric.id").replaceAll("-", "_")}`,
      type: "number",
    })),
  ];
}
async function availableFields(
  graph: Reader,
  def: ObjectValue,
  seen = new Set<string>(),
): Promise<ObjectValue[]> {
  const fields = (await outputFields(graph, record(def.source), seen)).filter(
    (f) => !String(f.name).startsWith("_"),
  );
  const counts = new Map<string, number>();
  for (const join of objects(def.joins ?? [], "joins")) {
    const tableId = str(join.rightTableId, "rightTableId"),
      right = await graph.get("dataTables", tableId),
      rightFields = (right.fields ?? []).filter(
        (f) => !String(f.name).startsWith("_"),
      );
    const leftKey = fields.find(
        (f) => (f.columnName ?? f.name) === join.leftKey,
      ),
      rightKey = rightFields.find(
        (f) => (f.columnName ?? f.name) === join.rightKey,
      );
    if (!leftKey || !rightKey) continue;
    const instance = counts.get(tableId) ?? 0;
    fields.push(
      ...rightFields
        .filter(
          (f) =>
            (f.columnName ?? f.name) !== (rightKey.columnName ?? rightKey.name),
        )
        .map((f) => ({ ...f, id: instance ? `${f.id}_j${instance}` : f.id! })),
    );
    counts.set(tableId, instance + 1);
  }
  return fields;
}
function fieldReferences(field: ObjectValue): string[] {
  const fieldId = str(field.id, "field.id");
  return [
    str(field.columnName ?? field.name, "field column"),
    `field_${fieldId.replaceAll("-", "_")}`,
  ];
}
async function validateRuntimeSelections(graph: Graph, def: ObjectValue) {
  const controls = record(def.runtimeControls);
  const fields = await availableFields(graph, def);
  const metrics = objects(def.metrics, "metrics");
  for (const kind of ["dimensions", "measures"]) {
    if (!controls[kind]) continue;
    const allowed = array(record(controls[kind]).allowedIds, "allowedIds");
    const available = kind === "dimensions" ? fields : metrics;
    if (
      new Set(allowed).size !== allowed.length ||
      allowed.some((id) => !available.some((item) => item.id === id))
    )
      throw new Error(
        "Runtime selection references unavailable field or measure",
      );
  }
}

function measureDependencies(expression: Json | undefined): string[] {
  if (!expression) return [];
  const node = record(expression);
  if (node.kind === "measure")
    return [str(node.measureId, "measure expression dependency")];
  if (node.kind !== "binary") return [];
  return [
    ...measureDependencies(node.left),
    ...measureDependencies(node.right),
  ];
}

function validateMetricDependencies(def: ObjectValue): void {
  const metrics = objects(def.metrics, "metrics");
  const byId = new Map(
    metrics.map((metric) => [str(metric.id, "metric.id"), metric]),
  );
  for (const metric of byId.values())
    for (const dependency of measureDependencies(metric.expression))
      if (!byId.has(dependency))
        throw new Error(
          `Calculated measure "${str(metric.name, "metric.name")}" references unavailable measure ${dependency}. Add the measure or update the calculated measure.`,
        );

  const visiting = new Set<string>(),
    visited = new Set<string>();
  const visit = (metricId: string) => {
    if (visiting.has(metricId))
      throw new Error("Calculated measure dependencies must be acyclic");
    if (visited.has(metricId)) return;
    visiting.add(metricId);
    const metric = byId.get(metricId)!;
    for (const dependency of measureDependencies(metric.expression))
      visit(dependency);
    visiting.delete(metricId);
    visited.add(metricId);
  };
  for (const metricId of byId.keys()) visit(metricId);
}

function validateReportingDefinition(def: ObjectValue): void {
  if (!def.reporting) return;
  const reporting = record(def.reporting);
  if (reporting.comparison && !reporting.dateRange)
    throw new Error("Report comparison requires a date range");
  if (
    reporting.totals &&
    array(def.selectedFields, "selectedFields").length > 16
  )
    throw new Error("Report totals support at most 16 dimensions");
}

function validateComparisonMeasures(
  def: ObjectValue,
  fields: ObjectValue[],
): void {
  if (!def.reporting || !record(def.reporting).comparison) return;
  const reporting = record(def.reporting);
  const metrics = objects(def.metrics, "metrics");
  const selected = reporting.measureIds
    ? new Set(array(reporting.measureIds, "measureIds"))
    : null;
  const byId = new Map(
    metrics.map((metric) => [str(metric.id, "metric.id"), metric]),
  );
  const checking = new Set<string>(),
    numeric = new Map<string, boolean>();
  const isNumeric = (metricId: string): boolean => {
    const cached = numeric.get(metricId);
    if (cached !== undefined) return cached;
    if (checking.has(metricId)) return false;
    checking.add(metricId);
    const metric = byId.get(metricId)!;
    let result: boolean;
    if (metric.expression) {
      result = measureDependencies(metric.expression).every(isNumeric);
    } else if (
      metric.aggregation === "count" ||
      metric.aggregation === "count_distinct"
    ) {
      result = true;
    } else {
      result = fields.some(
        (field) =>
          field.tableId === metric.sourceTable &&
          field.type === "number" &&
          fieldReferences(field).includes(str(metric.columnName, "columnName")),
      );
    }
    checking.delete(metricId);
    numeric.set(metricId, result);
    return result;
  };
  if (
    metrics.some(
      (metric) =>
        (!selected || selected.has(str(metric.id, "metric.id"))) &&
        !isNumeric(str(metric.id, "metric.id")),
    )
  )
    throw new Error("Report comparison requires numeric measures");
}

async function validateDerived(
  graph: Graph,
  def: ObjectValue,
  deferMetricValidation = false,
) {
  const sourceType = record(def.source).sourceType;
  validatePivotSortDefinition(def);
  if (!deferMetricValidation) validateMetricDependencies(def);
  validateReportingDefinition(def);
  const fields = await availableFields(graph, def);
  if (sourceType === "dataTable" && fields.length === 0) return;
  if (!deferMetricValidation) validateComparisonMeasures(def, fields);
  for (const selected of array(def.selectedFields, "selectedFields"))
    if (!fields.some((f) => f.id === selected))
      throw new Error(`Field ${selected} is not output by source`);
  for (const m of objects(def.metrics, "metrics"))
    if (
      m.columnName &&
      !fields.some(
        (f) =>
          f.tableId === m.sourceTable &&
          fieldReferences(f).includes(str(m.columnName, "metric column")),
      )
    )
      throw new Error("Metric column is not output by source");
  const columns = new Set(fields.flatMap(fieldReferences));
  const selected = array(def.selectedFields, "selectedFields"),
    metrics = objects(def.metrics, "metrics");
  const resultColumns = new Set(
    selected.length === 0 && metrics.length === 0
      ? fields.flatMap(fieldReferences)
      : [
          ...fields
            .filter((f) => selected.includes(f.id!))
            .flatMap(fieldReferences),
          ...metrics.map(
            (m) => `metric_${str(m.id, "metric.id").replaceAll("-", "_")}`,
          ),
        ],
  );
  for (const m of objects(def.metrics, "metrics"))
    columns.add(`metric_${str(m.id, "metric.id").replaceAll("-", "_")}`);
  for (const f of objects(def.filters ?? [], "filters"))
    if (!columns.has(str(f.field, "filter field")))
      throw new Error("Filter field is not output by source");
  for (const s of objects(def.sorts ?? [], "sorts")) {
    validatePivotValues(s);
    const sortField = str(s.field, "sort field");
    if (!resultColumns.has(sortField))
      throw new Error(
        `Sort field ${String(s.field)} is not output by source; expected one of: ${[
          ...resultColumns,
        ].join(", ")}`,
      );
  }
}
async function prune(graph: Graph, def: ObjectValue) {
  if (def.reporting) {
    const reporting = record(def.reporting);
    const selected = new Set(array(def.selectedFields, "selectedFields"));
    if (reporting.dateGrains)
      reporting.dateGrains = Object.fromEntries(
        Object.entries(record(reporting.dateGrains)).filter(([id]) =>
          selected.has(id),
        ),
      );
    if (reporting.pivotFields)
      reporting.pivotFields = array(
        reporting.pivotFields,
        "pivotFields",
      ).filter((id) => selected.has(id));
    if (reporting.measureIds) {
      const measures = array(reporting.measureIds, "measureIds").filter((id) =>
        objects(def.metrics, "metrics").some((metric) => metric.id === id),
      );
      if (measures.length) reporting.measureIds = measures;
      else delete reporting.measureIds;
    }
    if (reporting.topN) {
      const top = record(reporting.topN);
      if (
        !top.fieldId ||
        !selected.has(top.fieldId) ||
        !objects(def.metrics, "metrics").some(
          (metric) => metric.id === top.measureId,
        )
      )
        delete reporting.topN;
    }
    def.reporting = reporting;
  }
  const selected = new Set(array(def.selectedFields, "selectedFields"));
  const metricColumns = new Set(
    objects(def.metrics, "metrics").map(metricColumnAlias),
  );
  const sourceFields = await availableFields(graph, def);
  const sourceColumns = new Set(sourceFields.flatMap(fieldReferences));
  const sourceFieldsUnavailable =
    record(def.source).sourceType === "dataTable" && sourceFields.length === 0;
  if (def.filters)
    def.filters = objects(def.filters, "filters").filter((filter) => {
      const field = str(filter.field, "filter field");
      return (
        sourceFieldsUnavailable ||
        sourceColumns.has(field) ||
        !field.startsWith("metric_") ||
        metricColumns.has(field)
      );
    });
  const pivotFields = def.reporting
    ? array(record(def.reporting).pivotFields ?? [], "pivotFields")
    : [];
  if (def.sorts)
    def.sorts = objects(def.sorts, "sorts").filter((sort) => {
      const field = str(sort.field, "sort field");
      if (sort.pivotValues === undefined)
        return (
          sourceFieldsUnavailable ||
          sourceColumns.has(field) ||
          !field.startsWith("metric_") ||
          metricColumns.has(field)
        );
      return (
        metricColumns.has(field) &&
        pivotFields.every((fieldId) => selected.has(fieldId)) &&
        exactPivotTuple(sort, pivotFields)
      );
    });
  if (!def.runtimeControls) return;
  const controls = record(def.runtimeControls),
    next: ObjectValue = {};
  const filterIds = new Set(
    objects(def.filters ?? [], "filters").map((f) => f.id),
  );
  const filters = objects(controls.filters ?? [], "runtime filters").filter(
    (f) => filterIds.has(f.filterId),
  );
  if (filters.length) next.filters = filters;
  if (controls.sort) {
    const sort = record(controls.sort);
    const allowedFieldIds = array(
      sort.allowedFieldIds,
      "allowedFieldIds",
    ).filter(
      (v) =>
        array(def.selectedFields, "selectedFields").includes(v) ||
        objects(def.metrics, "metrics").some((m) => m.id === v),
    );
    if (allowedFieldIds.length) next.sort = { allowedFieldIds, maxKeys: 1 };
  }
  if (controls.limit) next.limit = controls.limit;
  if (controls.dimensions) {
    const selection = record(controls.dimensions);
    const availableIds = new Set(sourceFields.map((field) => field.id));
    const allowedIds = array(selection.allowedIds, "allowedIds").filter((id) =>
      availableIds.has(id),
    );
    if (allowedIds.length) next.dimensions = { ...selection, allowedIds };
  }
  if (controls.measures) {
    const selection = record(controls.measures);
    const allowedIds = array(selection.allowedIds, "allowedIds").filter((id) =>
      objects(def.metrics, "metrics").some((metric) => metric.id === id),
    );
    if (allowedIds.length) next.measures = { ...selection, allowedIds };
  }
  if (Object.keys(next).length) def.runtimeControls = next;
  else delete def.runtimeControls;
}
export function validateMetric(metric: ObjectValue, derived: boolean) {
  str(metric.id, "metric.id");
  str(metric.name, "metric.name");
  str(metric[derived ? "sourceTable" : "tableId"], "metric owner");
  if (
    !AGGREGATIONS.includes(
      str(metric.aggregation, "aggregation") as (typeof AGGREGATIONS)[number],
    )
  )
    throw new Error("Invalid aggregation");
  if (
    metric.expression !== undefined &&
    !isMeasureExpression(metric.expression)
  )
    throw new Error("Invalid measure expression");
  if (metric.contract !== undefined) {
    const contract = record(metric.contract);
    const kind = str(contract.kind, "metric.contract.kind");
    if (!isMeasureContract(metric.contract)) {
      // Only word the error here; isMeasureContract decides acceptance.
      if (
        Object.keys(contract).some(
          (key) =>
            key !== "kind" && !(kind === "additive" && key === "additiveOver"),
        )
      )
        throw new Error("Invalid measure contract property");
      if (!["additive", "ratio", "non-additive"].includes(kind))
        throw new Error("Invalid measure contract");
      if (kind === "additive" && contract.additiveOver !== undefined) {
        array(contract.additiveOver, "metric.contract.additiveOver");
        throw new Error("Invalid additive measure scope");
      }
      throw new Error("Invalid measure contract");
    }
    const problem = measureContractProblem(metric);
    if (problem) throw new Error(problem);
  }
  if (
    !metric.expression &&
    (metric.aggregation !== "count" || metric.columnName !== undefined)
  )
    str(metric.columnName, "columnName");
  if (metric.format) {
    const currency = record(metric.format).currency;
    if (
      currency !== undefined &&
      (typeof currency !== "string" || !/^[A-Za-z]{3}$/.test(currency))
    )
      throw new Error("Metric format currency must be a three-letter code");
  }
}
async function validateJoin(graph: Graph, join: ObjectValue) {
  if (!["inner", "left", "right", "full"].includes(str(join.type, "join.type")))
    throw new Error("Invalid join type");
  str(join.leftKey, "leftKey");
  str(join.rightKey, "rightKey");
  await graph.get("dataTables", id(join.rightTableId, "rightTableId"));
}
function stripSpec(value: Json): Json {
  if (Array.isArray(value)) return value.map(stripSpec);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => k !== "data" && k !== "datasets")
        .map(([k, v]) => [k, stripSpec(v)]),
    );
  return value;
}
function parseChartEncoding(value: Json | undefined) {
  if (value === undefined) return;
  const result = validateVisualizationEncoding(value);
  if (result) throw new Error(result);
  return record(normalizeVisualizationEncoding(value as VisualizationEncoding));
}
function safeExtra(extra: ObjectValue) {
  if (
    [
      "apiKey",
      "connectionString",
      "hasApiKey",
      "hasConnectionString",
      "sourceBindingVersion",
    ].some((k) => k in extra)
  )
    throw new Error(
      "Credential fields, credential flags, and sourceBindingVersion cannot be set through extra",
    );
  if (stable(extra).includes("secret:"))
    throw new Error("Secret references are restricted to credential slots");
}
const secretRefPattern = /^secret:[0-9a-f-]{36}$/i;
// Defines credential slots that connector commands may write after host staging.
// credentialRef is not command-writable and never appears in connector configs.
const COMMAND_WRITABLE_CREDENTIAL_SLOTS = [
  "apiKey",
  "connectionString",
] as const;
function assertNoInheritedCredentialExfil(
  config: ObjectValue,
  args: ObjectValue,
  extra: ObjectValue | undefined,
) {
  if (!extra || Object.keys(extra).length === 0) return;
  const inherited = Object.entries(config)
    .filter(
      ([, value]) => typeof value === "string" && secretRefPattern.test(value),
    )
    .map(([key]) => key);
  const carried = inherited.filter(
    (key) => args[key] === undefined && !(key in extra),
  );
  if (carried.length)
    throw new Error(
      `Cannot change connector configuration while carrying inherited credential(s) [${carried.join(
        ", ",
      )}] without re-affirming or clearing them`,
    );
}
function configEdit(
  config: ObjectValue,
  args: ObjectValue,
  host: boolean,
  protectInheritedCredentials = false,
) {
  const credentials: [string, string][] = [];
  for (const k of COMMAND_WRITABLE_CREDENTIAL_SLOTS) {
    if (args[k] === undefined) continue;
    const value = args[k];
    if (typeof value !== "string")
      throw new Error("Credential must be a string");
    if (!host) throw new Error("Credentials must be staged through the host");
    if (value && !secretRefPattern.test(value))
      throw new Error("Only staged SecretRefs may be persisted");
    credentials.push([k, value]);
  }
  const extra = args.extra ? record(args.extra) : undefined;
  if (extra) safeExtra(extra);
  if (protectInheritedCredentials)
    assertNoInheritedCredentialExfil(config, args, extra);
  for (const [k, value] of credentials) {
    if (value) config[k] = value;
    else delete config[k];
  }
  if (extra) Object.assign(config, extra);
}
/** Who a created artifact is recorded as made by; the caller when omitted. */
type Author = { kind: "user" | "agent"; name?: string };
export async function execute(
  graph: Graph,
  commands: Command[],
  workspaceId: string,
  now: number,
  options: { host?: boolean; service?: boolean; author?: Author } = {},
) {
  if (commands.length > 200)
    throw new Error("A batch is limited to 200 commands");
  const results: { id?: string; value: Json }[] = [];
  const step = batchStep(graph, commands, workspaceId, now, options);
  for (const [index, command] of commands.entries()) {
    const value = await step(index);
    results.push(clean({ ...(command.id ? { id: command.id } : {}), value }));
  }
  return results;
}
/**
 * Runs one command of a batch, by index, under the rules the whole batch gives
 * it: metric checks wait for the last command that edits the same metrics.
 */
export function batchStep(
  graph: Graph,
  commands: Command[],
  workspaceId: string,
  now: number,
  options: { host?: boolean; service?: boolean } = {},
): (index: number) => Promise<Json> {
  const metricMutationPaths = new Set([
    "addMetric",
    "updateMetric",
    "removeMetric",
    "setInsightMetrics",
  ]);
  const targetId = (command: Command) => {
    const args = record(command.args);
    const value = args.nodeId ?? args.id;
    return typeof value === "string" ? value : undefined;
  };
  const lastMetricMutation = new Map<string, number>();
  commands.forEach((command, index) => {
    if (!metricMutationPaths.has(command.path)) return;
    const target = targetId(command);
    if (target) lastMetricMutation.set(target, index);
  });
  return async (index) => {
    const command = commands[index]!;
    if (
      !Object.values(COMMAND_PATHS).includes(
        command.path as (typeof COMMAND_PATHS)[keyof typeof COMMAND_PATHS],
      )
    )
      throw new Error(`Unknown command ${command.path}`);
    const target = targetId(command);
    return run(graph, command, workspaceId, now, {
      ...options,
      deferMetricValidation:
        target !== undefined && index < (lastMetricMutation.get(target) ?? -1),
    });
  };
}
async function run(
  graph: Graph,
  command: Command,
  workspaceId: string,
  now: number,
  options: {
    host?: boolean;
    service?: boolean;
    author?: Author;
    deferMetricValidation?: boolean;
  },
): Promise<Json> {
  const a = record(command.args),
    p = command.path;
  if (
    options.service &&
    (["apiKey", "connectionString"].some((k) => a[k] !== undefined) ||
      p === "refreshDataTableCmd")
  )
    throw new Error("Service principal cannot perform this command");
  const madeBy: ObjectValue = {
    kind: options.author?.kind ?? (options.service ? "agent" : "user"),
    ...(options.author?.name ? { name: options.author.name } : {}),
  };
  const create = async (table: ArtifactTable, attrs: Partial<ArtifactRow>) => {
    const key = id(a.id);
    if (await graph.has(table, key))
      throw new Error(`${artifactKinds[table]} ${key} already exists`);
    const row = {
      workspaceId,
      id: key,
      name: str(a.name, "name"),
      revision: 0,
      createdAt: now,
      updatedAt: now,
      ...attrs,
    };
    graph.set(table, row);
    return { id: key };
  };
  const find = async () => {
    const key = id(a.id);
    const rows = await Promise.all(
      artifactTables.map((t) => graph.find(t, key)),
    );
    const at = rows.findIndex((row) => row);
    if (at < 0) throw new Error(`Node ${key} not found`);
    return { t: artifactTables[at]!, row: rows[at]! };
  };
  if (p === "getOrCreateDataSource" || p === "createDataSource") {
    const existing = await graph.find("dataSources", id(a.id));
    if (existing && p === "getOrCreateDataSource") return { id: existing.id };
    const type = str(a.type, "type"),
      config: ObjectValue =
        type === "googleAnalytics" ? { sourceBindingVersion: "v2" } : {};
    configEdit(config, a, options.host ?? false);
    return await create("dataSources", {
      kind: type,
      storage: "live",
      config,
      createdBy: a.createdBy ? record(a.createdBy) : madeBy,
    });
  }
  if (p === "setDataSourceConfig") {
    const row = await graph.get("dataSources", id(a.id));
    if (row.kind === "convex")
      throw new Error("Convex queries require column review");
    const config = { ...row.config };
    // Persisted rows have positive revisions. Revision zero identifies a source
    // created only in this batch/draft, whose credential came from this caller
    // rather than being inherited from canonical state.
    configEdit(config, a, options.host ?? false, row.revision > 0);
    row.config = config;
    for (const table of await graph.scan("dataTables", {
      dataSourceId: row.id,
    }))
      table.refreshRevision = crypto.randomUUID();
    return { ok: true };
  }
  if (p === "createDataTable") {
    await graph.get("dataSources", id(a.dataSourceId, "dataSourceId"));
    if (a.dataFrameId) await graph.get("dataFrames", id(a.dataFrameId));
    const state = clean(parseStoredDataTableState(a, "CreateDataTable"));
    for (const metric of state.metrics)
      validateMetric(metric as unknown as ObjectValue, false);
    return await create("dataTables", {
      dataSourceId: id(a.dataSourceId),
      refreshRevision: crypto.randomUUID(),
      table: str(a.table, "table"),
      sourceSchema: (state.sourceSchema ?? null) as unknown as Json,
      fields: state.fields as unknown as ObjectValue[],
      metrics: state.metrics as unknown as ObjectValue[],
      ...(state.origin
        ? { origin: state.origin as unknown as ObjectValue }
        : {}),
      dataFrameId: a.dataFrameId ? str(a.dataFrameId, "dataFrameId") : null,
    });
  }
  if (p === "setDataTableSchema") {
    const row = await graph.get("dataTables", id(a.id));
    parseStoredDataTableState({ ...row, sourceSchema: a.sourceSchema }, p);
    row.sourceSchema = a.sourceSchema!;
    row.refreshRevision = crypto.randomUUID();
    return { ok: true };
  }
  if (p === "setDataTableOrigin") {
    const row = await graph.get("dataTables", id(a.id));
    row.origin = parseTableOrigin(a.origin, p) as unknown as ObjectValue;
    row.refreshRevision = crypto.randomUUID();
    return { ok: true };
  }
  if (p === "refreshDataTableCmd") {
    const row = await graph.get("dataTables", id(a.id));
    await graph.get("dataFrames", id(a.dataFrameId));
    row.dataFrameId = str(a.dataFrameId, "dataFrameId");
    row.lastFetchedAt = now;
    row.refreshRevision = crypto.randomUUID();
    return { ok: true };
  }
  if (p === "getOrCreateInsightDraft" || p === "createInsightCmd") {
    const source = record(a.source);
    if (p === "getOrCreateInsightDraft") {
      if (source.sourceType !== "dataTable")
        throw new Error("GetOrCreateInsightDraft source must be a DataTable");
      await requireSource(graph, source);
      const existing = (await graph.scan("insights")).find((row) => {
        if (row.newChart) return false;
        const candidate = record(row.definition?.source ?? {});
        if (
          candidate.sourceType !== "dataTable" ||
          candidate.sourceId !== source.sourceId
        )
          return false;
        return isUnmodifiedDraft(
          storedInsightDefinitionSchema.parse(row.definition),
        );
      });
      if (existing) return { id: existing.id };
    }
    await requireSource(graph, source, id(a.id));
    const def: ObjectValue = {
      source,
      selectedFields: a.selectedFields ?? [],
      metrics: a.metrics ?? [],
      filters: [],
      sorts: [],
      joins: [],
    };
    storedInsightDefinitionSchema.parse(def);
    for (const metric of objects(def.metrics, "metrics"))
      validateMetric(metric, true);
    await validateDerived(graph, def, options.deferMetricValidation);
    return await create("insights", {
      definition: def,
      createdBy: madeBy,
    });
  }
  if (
    [
      "setInsightSource",
      "selectFields",
      "setInsightMetrics",
      "setInsightFilter",
      "setInsightSort",
      "setInsightReporting",
      "setInsightRuntimeControls",
      "addJoin",
      "updateJoin",
      "removeJoin",
    ].includes(p)
  ) {
    const row = await graph.get("insights", id(a.id));
    const def = definition(row);
    if (p === "setInsightSource") {
      await requireSource(graph, record(a.source), row.id);
      def.source = record(a.source);
    }
    if (p === "selectFields") {
      const fields = array(a.fieldIds, "fieldIds");
      if (fields.some((v) => typeof v !== "string"))
        throw new Error("Invalid fieldIds");
      def.selectedFields = fields;
      await prune(graph, def);
    }
    if (p === "setInsightMetrics") {
      const metrics = objects(a.metrics, "metrics");
      const metricIds = metrics.map((metric) => str(metric.id, "metric.id"));
      if (new Set(metricIds).size !== metricIds.length)
        throw new Error("Metric ids must be unique");
      for (const metric of metrics) validateMetric(metric, true);
      def.metrics = metrics;
      await prune(graph, def);
    }
    if (p === "setInsightFilter") {
      def.filters = objects(a.filters, "filters").map((f, i) => ({
        ...f,
        id: typeof f.id === "string" ? f.id : `${row.id}:filter:${i}`,
      }));
      await prune(graph, def);
    }
    if (p === "setInsightSort") {
      def.sorts = objects(a.sorts, "sorts");
      for (const s of objects(def.sorts, "sorts")) {
        str(s.field, "field");
        if (s.direction !== "asc" && s.direction !== "desc")
          throw new Error("Invalid sort direction");
        validatePivotValues(s);
      }
    }
    if (p === "setInsightReporting") {
      if (a.reporting === undefined) delete def.reporting;
      else {
        const reporting = reportingSchema.parse(a.reporting);
        const selected = new Set(array(def.selectedFields, "selectedFields"));
        const dimensions = [
          ...Object.keys(reporting.dateGrains ?? {}),
          ...(reporting.pivotFields ?? []),
        ];
        if (
          reporting.measureIds?.some(
            (id) =>
              !objects(def.metrics, "metrics").some(
                (metric) => metric.id === id,
              ),
          )
        )
          throw new Error("Selected measure is unavailable");
        if (dimensions.some((field) => !selected.has(field)))
          throw new Error("Reporting dimension must be selected");
        if (
          reporting.topN &&
          (!selected.has(reporting.topN.fieldId) ||
            !objects(def.metrics, "metrics").some(
              (metric) => metric.id === reporting.topN!.measureId,
            ))
        )
          throw new Error(
            "Top N references an unavailable dimension or measure",
          );
        def.reporting = a.reporting;
      }
      await prune(graph, def);
    }
    if (p === "setInsightRuntimeControls") {
      if (a.runtimeControls === undefined) delete def.runtimeControls;
      else {
        runtimeControlsSchema.parse(a.runtimeControls);
        def.runtimeControls = a.runtimeControls;
        await validateRuntimeSelections(graph, def);
        const controls = record(a.runtimeControls);
        const filters = objects(def.filters ?? [], "filters");
        if (controls.sort) {
          const allowed = array(
            record(controls.sort).allowedFieldIds,
            "allowedFieldIds",
          );
          const resultIds = new Set([
            ...array(def.selectedFields, "selectedFields"),
            ...objects(def.metrics, "metrics").map((m) => m.id),
          ]);
          if (allowed.some((field) => !resultIds.has(field)))
            throw new Error("Runtime control sort field not found");
        }
        for (const c of objects(controls.filters ?? [], "controls.filters"))
          if (!filters.some((f) => f.id === c.filterId))
            throw new Error("Runtime control references missing filter");
      }
    }
    if (p.endsWith("Join")) {
      const joins = objects(def.joins ?? [], "joins");
      if (p === "addJoin") {
        const join = record(a.join);
        await validateJoin(graph, join);
        joins.push(join);
      } else {
        const index = a.joinIndex;
        if (
          typeof index !== "number" ||
          !Number.isInteger(index) ||
          index < 0 ||
          index >= joins.length
        )
          throw new Error("Join index out of range");
        if (p === "removeJoin") joins.splice(index, 1);
        else {
          const updates = record(a.updates);
          if (!Object.keys(updates).length)
            throw new Error("Updates are required");
          const join = { ...joins[index], ...updates };
          await validateJoin(graph, join);
          joins[index] = join;
        }
      }
      def.joins = joins;
      await prune(graph, def);
    }
    await validateDerived(graph, def, options.deferMetricValidation);
    row.definition = def;
    return { ok: true };
  }
  if (
    [
      "addField",
      "updateField",
      "removeField",
      "addMetric",
      "updateMetric",
      "removeMetric",
    ].includes(p)
  ) {
    const key = id(a.nodeId, "nodeId"),
      t = (await graph.has("dataTables", key)) ? "dataTables" : "insights",
      row = await graph.get(t, key),
      isField = p.endsWith("Field"),
      def = t === "insights" ? definition(row) : null;
    const collection = isField ? "fields" : "metrics";
    if (def && isField) {
      if (p === "updateField")
        throw new Error("UpdateField is not supported on an Insight");
      const selected = array(def.selectedFields, "selectedFields"),
        fieldId =
          p === "addField"
            ? str(record(a.field).id, "field.id")
            : str(a.fieldId, "fieldId"),
        at = selected.indexOf(fieldId);
      if (p === "addField") {
        if (at !== -1) throw new Error("Field already exists");
        selected.push(fieldId);
      } else {
        if (at === -1) throw new Error("Field not found");
        selected.splice(at, 1);
      }
    } else {
      const list = def
        ? objects(def.metrics, "metrics")
        : [...(row[collection] ?? [])];
      const adding = p.startsWith("add"),
        removing = p.startsWith("remove"),
        item = adding ? record(a[isField ? "field" : "metric"]) : null,
        key = adding
          ? str(item!.id, "item.id")
          : str(a[isField ? "fieldId" : "metricId"], "itemId"),
        at = list.findIndex((x) => x.id === key);
      if (adding) {
        if (at !== -1) throw new Error("Item already exists");
        list.push(item!);
      } else {
        if (at === -1) throw new Error("Item not found");
        if (removing) {
          if (def && !isField && !options.deferMetricValidation) {
            const removed = list[at]!;
            const dependent = list.find(
              (metric, index) =>
                index !== at &&
                measureDependencies(metric.expression).includes(key),
            );
            if (dependent)
              throw new Error(
                `Cannot remove measure "${str(removed.name, "metric.name")}". Calculated measure "${str(dependent.name, "metric.name")}" depends on it; remove or update the calculated measure first.`,
              );
          }
          list.splice(at, 1);
        } else {
          const updates = record(a.updates);
          if (!Object.keys(updates).length)
            throw new Error("Updates are required");
          const current = list[at]!;
          if (
            isField &&
            a.onlyIfSensitivity !== undefined &&
            (current.sensitivity ?? "unclassified") !== a.onlyIfSensitivity
          )
            return { ok: true, skipped: true };
          list[at] = {
            ...current,
            // Without a columnName the name is also the physical column. Keep
            // it, so a rename never points the field at another column's data.
            ...(isField && current.columnName === undefined
              ? { columnName: current.name }
              : {}),
            ...updates,
            id: key,
          };
        }
      }
      if (!isField) for (const m of list) validateMetric(m, t === "insights");
      if (def) def.metrics = list;
      else {
        row[collection] = list;
        row.refreshRevision = crypto.randomUUID();
        parseStoredDataTableState(row, p);
      }
    }
    if (def) {
      await prune(graph, def);
      await validateDerived(graph, def, options.deferMetricValidation);
      row.definition = def;
    }
    return { ok: true, target: { kind: artifactKinds[t], id: row.id } };
  }
  if (p === "createVisualizationCmd") {
    const insightId = id(a.insightId);
    const insight = await graph.get("insights", insightId);
    if (insight.newChart)
      throw new Error("Finish the chart on its dashboard first");
    const encoding = parseChartEncoding(a.encoding) ?? {};
    const output = await outputFields(graph, {
      sourceType: "insight",
      sourceId: insightId,
    });
    if (output.length > 0) {
      const available = await availableFields(graph, definition(insight));
      const references = new Set<string>();
      for (const field of output) {
        const fieldId = str(field.id, "field.id");
        const columnName = str(field.columnName ?? field.name, "field column");
        references.add(columnName);
        references.add(field.name as string);
        references.add(
          `${columnName.startsWith("metric_") ? "metric" : "field"}:${fieldId}`,
        );
        const sourceField = available.find(
          (candidate) => candidate.id === field.id,
        );
        if (sourceField) {
          references.add(
            str(sourceField.columnName ?? sourceField.name, "source column"),
          );
          references.add(str(sourceField.name, "source field name"));
        }
      }
      for (const channel of ENCODING_VALUE_CHANNELS) {
        const reference = encoding[channel];
        if (
          typeof reference === "string" &&
          reference !== "" &&
          !reference.includes("(") &&
          !references.has(reference)
        )
          throw new Error(
            `Encoding ${channel} reference is not output by Insight`,
          );
      }
    }
    return create("visualizations", {
      insightId: str(a.insightId, "insightId"),
      chartType: str(a.visualizationType, "visualizationType"),
      encoding,
      options: { spec: stripSpec(a.spec ?? {}) },
      createdBy: madeBy,
    });
  }
  if (p === "setChartType" || p === "setChartEncoding") {
    const row = await graph.get("visualizations", id(a.id));
    if (p === "setChartType")
      row.chartType = str(a.visualizationType, "visualizationType");
    else {
      row.encoding = parseChartEncoding(a.encoding);
      if (a.spec !== undefined) row.options = { spec: stripSpec(a.spec) };
    }
    return { ok: true };
  }
  if (p === "createDashboardCmd")
    return await create("dashboards", {
      description: typeof a.description === "string" ? a.description : null,
      layout: [],
      controls: null,
      createdBy: madeBy,
    });
  if (
    [
      "addDashboardItemCmd",
      "updateDashboardItemCmd",
      "setDashboardLayout",
      "removeDashboardItemCmd",
      "patchDashboardItemOverrideCmd",
      "setDashboardControls",
      "fanOutDashboardItemsCmd",
    ].includes(p)
  )
    return await dashboardCommand(graph, p, a);
  if (p === "renameNode") {
    const { t, row } = await find();
    row.name = str(a.name, "name");
    return { ok: true, renamed: { kind: artifactKinds[t], id: row.id } };
  }
  if (p === "deleteNode") {
    const key = id(a.id),
      { t: table } = await find();
    if (table === "insights" && (await graph.get(table, key)).newChart)
      throw new Error("Discard the unfinished chart with its revision");
    if (table === "dataFrames")
      throw new Error(
        "Data frames are removed through their host, not deleted as nodes",
      );
    if (a.ifUnused !== undefined && typeof a.ifUnused !== "boolean")
      throw new Error("ifUnused must be true or false");
    if (a.ifEmpty !== undefined && typeof a.ifEmpty !== "boolean")
      throw new Error("ifEmpty must be true or false");
    if (a.ifEmpty === true && table !== "dataTables")
      throw new Error("ifEmpty applies only to data tables");
    const node = { kind: artifactKinds[table], id: key };
    // Judged in the same transaction as the delete, so data that lands after
    // a client decided the table was empty still keeps it.
    if (a.ifEmpty === true) {
      const dataFrameId = (await graph.get(table, key)).dataFrameId;
      if (dataFrameId)
        return {
          ok: true,
          kept: node,
          usedBy: [{ kind: artifactKinds.dataFrames, id: String(dataFrameId) }],
        };
    }
    const removal = await removeNode(graph, table, key, a.ifUnused === true);
    if ("usedBy" in removal)
      return { ok: true, kept: node, usedBy: removal.usedBy };
    return {
      ok: true,
      deleted: node,
      orphanedNodes: removal.orphaned,
      removedTiles: removal.removedTiles,
    };
  }
  throw new Error(`Unimplemented command ${p}`);
}
/** A tile's sort override list, when it has one. */
function tileSorts(item: ObjectValue): Json[] | undefined {
  const overrides = item.overrides;
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides))
    return undefined;
  return Array.isArray(overrides.sorts) ? overrides.sorts : undefined;
}
/**
 * A tile's sort override runs as the Insight's runtime sort, which the host
 * limits to one key (`maxKeys` in `insightCodec.ts`).  A longer list would
 * save and then fail every time the tile loads.
 */
function tileSortKeyLimit(keys: number): string {
  return `A tile sort override takes one key, not ${keys}. Send one { field, direction }.`;
}
/**
 * A tile override runs through a control the tile's Insight declares for
 * viewers (`runtimeControls`).  One the Insight does not declare would save
 * and then replace the tile with an error every time it loads, so setting it
 * is refused here, where the caller can still act on the reason.
 *
 * The checks follow what the tile runtime resolves (`resolveDashboardRuntime`
 * in the app) and what the host then accepts.  They are a second statement of
 * those rules, because this bundle cannot import either.
 *
 * Only `PatchDashboardItemOverride` asks this.  The commands that write whole
 * items (`AddDashboardItem`, `SetDashboardLayout`, `FanOutDashboardItems`)
 * send back overrides saved before the rule, and refusing those would stop an
 * unrelated layout save.  Removing an override never comes here.
 */
async function requireDeclaredOverride(
  graph: Graph,
  item: ObjectValue,
  patch: ObjectValue,
) {
  if (item.type !== "visualization" || typeof item.visualizationId !== "string")
    throw new Error(
      "Only a chart item takes a sort, limit, or filter override.",
    );
  const visualization = await graph.get("visualizations", item.visualizationId);
  await requireRunnableOverride(
    graph,
    await graph.get("insights", str(visualization.insightId, "insightId")),
    patch,
  );
}
async function requireRunnableOverride(
  graph: Reader,
  insight: ArtifactRow,
  patch: ObjectValue,
) {
  const def = definition(insight),
    controls = def.runtimeControls ? record(def.runtimeControls) : {},
    name = `The Insight "${insight.name}"`;
  if (patch.kind === "limit") {
    if (!controls.limit)
      throw new Error(
        `${name} does not offer viewers a limit, so this tile cannot take a limit override. Declare runtimeControls.limit on the Insight first.`,
      );
    const { min, max } = record(controls.limit),
      limit = patch.value;
    // Anything but a number is refused when the stored layout is parsed.
    if (typeof limit !== "number") return;
    // The host counts rows: it takes a whole number and nothing else.
    if (!Number.isInteger(limit))
      throw new Error(
        `A limit override is a whole number of rows, not ${limit}.`,
      );
    if (
      typeof min === "number" &&
      typeof max === "number" &&
      (limit < min || limit > max)
    )
      throw new Error(
        `${name} offers viewers a limit of ${min} to ${max} rows, so this tile cannot take a limit override of ${limit}.`,
      );
    return;
  }
  const fields = await availableFields(graph, def);
  if (patch.kind === "sorts")
    requireDeclaredSort(name, def, controls, fields, patch);
  else requireDeclaredFilter(name, def, controls, fields, record(patch.value));
}
/**
 * Whether a tile runs an override it holds. One saved before the Insight
 * dropped or changed the control is ignored, and the Insight's own setting
 * runs instead.
 */
export async function tileOverrideRuns(
  graph: Reader,
  insight: ArtifactRow,
  patch: ObjectValue,
): Promise<boolean> {
  try {
    await requireRunnableOverride(graph, insight, patch);
    return true;
  } catch {
    return false;
  }
}
function requireDeclaredSort(
  name: string,
  def: ObjectValue,
  controls: ObjectValue,
  fields: ObjectValue[],
  patch: ObjectValue,
) {
  if (!controls.sort)
    throw new Error(
      `${name} does not offer viewers a sort, so this tile cannot take a sort override. Declare runtimeControls.sort on the Insight first.`,
    );
  const allowed = array(
      record(controls.sort).allowedFieldIds,
      "allowedFieldIds",
    ),
    metrics = objects(def.metrics, "metrics");
  // A key names an allowed field or metric by its id, its result-column
  // alias, or the name of its column.  Both alias forms are taken for every
  // id: a column selected from an upstream insight keeps that insight's
  // metric id but is aliased as a field.  The first allowed id a key names is
  // the one the tile sorts by.
  const references = (allowedId: Json) => {
    const key = String(allowedId).replaceAll("-", "_"),
      field = fields.find((f) => f.id === allowedId),
      metric = metrics.find((m) => m.id === allowedId);
    const named = field
      ? [field.columnName ?? field.name]
      : [metric?.name, metric?.columnName];
    return [allowedId, `field_${key}`, `metric_${key}`, ...named];
  };
  // On a pivoted Insight a metric is one column per pivot value.  The host
  // sorts a tile by the cell the Insight's own sort on that metric names, and
  // refuses a metric with no such sort (`tileSortRuns` in the app).
  const pivotFields = def.reporting
    ? array(record(def.reporting).pivotFields ?? [], "pivotFields")
    : [];
  for (const sort of objects(patch.value, "sorts")) {
    const sortField = str(sort.field, "sort field"),
      sortId = allowed.find((allowedId) =>
        references(allowedId).includes(sortField),
      );
    if (sortId === undefined)
      throw new Error(
        `${name} does not offer viewers a sort by "${sortField}", so this tile cannot take that sort override. Sort by the id of a field or metric in runtimeControls.sort.allowedFieldIds.`,
      );
    const metric = metrics.find((m) => m.id === sortId);
    if (
      metric &&
      pivotFields.length &&
      !objects(def.sorts ?? [], "sorts").some(
        (saved) =>
          (saved.field === sortId ||
            saved.field === metricColumnAlias(metric)) &&
          exactPivotTuple(saved, pivotFields),
      )
    )
      throw new Error(
        `${name} is pivoted, so a tile can sort by a metric only when the Insight sorts by one of its pivot cells, and it has no such sort on "${String(metric.name)}". Sort the tile by another field or metric, or sort the Insight by a cell of this metric first.`,
      );
  }
}
function requireDeclaredFilter(
  name: string,
  def: ObjectValue,
  controls: ObjectValue,
  fields: ObjectValue[],
  value: ObjectValue,
) {
  const field = str(value.field, "field"),
    cleared = value.cleared === true,
    saved = objects(def.filters ?? [], "filters"),
    aliases = fields.flatMap((f) => {
      const [column, alias] = fieldReferences(f);
      return column === field ? [alias] : [];
    }),
    onField = (filter: ObjectValue) =>
      filter.field === field ||
      (typeof filter.field === "string" && aliases.includes(filter.field)),
    declared = objects(controls.filters ?? [], "runtime filters").flatMap(
      (control) => {
        const filter = saved.find((f) => f.id === control.filterId);
        return filter ? [{ control, filter }] : [];
      },
    ),
    // An id names its declaration.  Without one the tile runtime takes the
    // declared filter on the field, stored by column name or by alias, that
    // has the override's operator; a clear has no operator to match.
    matches =
      value.id === undefined
        ? declared.filter(
            ({ filter }) =>
              onField(filter) &&
              (cleared || filter.operator === value.operator),
          )
        : declared.filter(({ control }) => control.filterId === value.id);
  if (matches.length > 1)
    throw new Error(
      `${name} offers viewers more than one filter that matches "${field}". Send the override with the id of the saved filter it changes.`,
    );
  const match = matches[0];
  if (!match) {
    let missing = `the filter "${String(value.id)}"`;
    if (value.id === undefined)
      missing = cleared
        ? `a filter on "${field}"`
        : `a "${String(value.operator)}" filter on "${field}"`;
    throw new Error(
      `${name} does not offer viewers ${missing}, so this tile cannot take that filter override. Declare the filter in runtimeControls.filters on the Insight first.`,
    );
  }
  // The saved filter stays the authority for field and operator: the tile
  // runs it with the override's value, whatever the override itself says.
  if (!onField(match.filter))
    throw new Error(
      `The filter "${String(value.id)}" of ${name} is on "${String(match.filter.field)}", not "${field}". Send the override for that field.`,
    );
  if (!cleared && match.filter.operator !== value.operator)
    throw new Error(
      `${name} offers viewers a "${String(match.filter.operator)}" filter on "${field}", so this tile cannot take a "${String(value.operator)}" override of it. Send the override with that operator.`,
    );
  // The host runs the value against the saved filter, and refuses one that
  // does not fit it; the tile sends a null value as a clear, whether or not
  // it is flagged.  Only the value written here is checked.
  const problem = runtimeFilterValueProblem(
    {
      required: match.control.required === true,
      allowClear: match.control.allowClear === true,
    },
    match.filter as Parameters<typeof runtimeFilterValueProblem>[1],
    cleared || value.value === null ? null : value.value,
  );
  if (problem === "RUNTIME_FILTER_VALUE_INVALID")
    throw new Error(
      `${name} cannot run its "${String(match.filter.operator)}" filter on "${field}" with ${JSON.stringify(value.value)}. Send a value of the saved filter's kind: a list for "in", a { low, high } range for "between", and otherwise one value of the same type.`,
    );
  // A required filter cannot be cleared either; the codec never lets it
  // allow clearing.
  if (problem)
    throw new Error(
      `${name} does not let viewers clear its filter on "${field}", so this tile cannot take a cleared filter override. Set allowClear on that filter in runtimeControls.filters first.`,
    );
}
async function dashboardCommand(
  graph: Graph,
  p: string,
  a: ObjectValue,
): Promise<Json> {
  const row = await graph.get("dashboards", id(a.dashboardId));
  let items = clean(row.layout ?? []);
  const created: string[] = [];
  const itemAt = () => {
    const index = items.findIndex((x) => x.id === a.itemId);
    if (index < 0) throw new Error("Dashboard item not found");
    return index;
  };
  if (p === "addDashboardItemCmd") {
    const item = record(a.item);
    if (item.type === "visualization")
      await graph.get(
        "visualizations",
        id(item.visualizationId, "visualizationId"),
      );
    const positioned = [item.x, item.y, item.width, item.height].every(
      (value) => typeof value === "number" && Number.isFinite(value),
    );
    if (
      positioned &&
      items.some(
        (existing) =>
          [existing.x, existing.y, existing.width, existing.height].every(
            (value) => typeof value === "number" && Number.isFinite(value),
          ) &&
          (item.x as number) <
            (existing.x as number) + (existing.width as number) &&
          (item.x as number) + (item.width as number) >
            (existing.x as number) &&
          (item.y as number) <
            (existing.y as number) + (existing.height as number) &&
          (item.y as number) + (item.height as number) > (existing.y as number),
      )
    )
      item.y = items.reduce(
        (bottom, existing) =>
          typeof existing.y === "number" && typeof existing.height === "number"
            ? Math.max(bottom, existing.y + existing.height)
            : bottom,
        0,
      );
    items.push(item);
  }
  if (p === "setDashboardLayout") items = objects(a.items, "items");
  if (p === "removeDashboardItemCmd") items.splice(itemAt(), 1);
  if (p === "updateDashboardItemCmd") {
    const i = itemAt(),
      old = items[i]!,
      updates = record(a.updates);
    const allowed = [
      "visualizationId",
      "view",
      "content",
      "aboutItemIds",
      "x",
      "y",
      "width",
      "height",
    ];
    if (
      Object.keys(updates).some(
        (k) => !allowed.includes(k) && k !== "id" && k !== "type",
      )
    )
      throw new Error("Unsupported dashboard update");
    items[i] = {
      ...old,
      ...Object.fromEntries(
        Object.entries(updates).filter(([k]) => allowed.includes(k)),
      ),
      id: old.id!,
      type: old.type!,
    };
    // Null puts a note back to being about every chart on the dashboard.
    if (items[i]!.aboutItemIds === null) delete items[i]!.aboutItemIds;
  }
  if (p === "patchDashboardItemOverrideCmd") {
    const item = items[itemAt()]!,
      patch = record(a.patch),
      overrides = { ...(item.overrides ? record(item.overrides) : {}) };
    if (patch.kind === "filter") {
      const field = str(patch.field, "field"),
        filters = objects(overrides.filters ?? [], "filters").filter(
          (f) => f.field !== field,
        );
      if (patch.value !== null) {
        const value = record(patch.value);
        if (value.field !== field) throw new Error("Filter field mismatch");
        await requireDeclaredOverride(graph, item, patch);
        filters.push(value);
      }
      overrides.filters = filters;
    } else if (patch.kind === "sorts" || patch.kind === "limit") {
      if (
        patch.kind === "sorts" &&
        Array.isArray(patch.value) &&
        patch.value.length > 1
      )
        throw new Error(tileSortKeyLimit(patch.value.length));
      // An empty sort list removes the override, as null does.
      const removes =
        patch.value === null ||
        (Array.isArray(patch.value) && patch.value.length === 0);
      if (!removes) await requireDeclaredOverride(graph, item, patch);
      if (patch.value === null) delete overrides[patch.kind];
      else overrides[patch.kind] = patch.value!;
    } else throw new Error("Unknown override patch");
    if (Array.isArray(overrides.filters) && overrides.filters.length === 0)
      delete overrides.filters;
    if (Array.isArray(overrides.sorts) && overrides.sorts.length === 0)
      delete overrides.sorts;
    if (Object.keys(overrides).length) item.overrides = overrides;
    else delete item.overrides;
  }
  if (p === "setDashboardControls") row.controls = a.controls!;
  if (p === "fanOutDashboardItemsCmd") {
    const source = items.find((x) => x.id === a.sourceItemId);
    if (!source || source.type !== "visualization" || !source.visualizationId)
      throw new Error("Source must be a visualization item");
    // Each clone copies the source's overrides, so a longer list saved before
    // the one-key rule would be written again onto every new tile.
    const sourceSortKeys = tileSorts(source)?.length ?? 0;
    if (sourceSortKeys > 1)
      throw new Error(
        `The source item's sort override has ${sourceSortKeys} keys, and a tile sort takes one. Patch it to one key before repeating the item.`,
      );
    const placements = objects(a.placements, "placements");
    if (!placements.length) throw new Error("Placements must not be empty");
    const field = str(a.field, "field");
    for (const placement of placements) {
      if (!Object.hasOwn(placement, "value"))
        throw new Error("Placement value is required");
      const key = id(placement.id);
      const overrides = clean(source.overrides ? record(source.overrides) : {});
      overrides.filters = [
        ...objects(overrides.filters ?? [], "filters").filter(
          (f) => f.field !== field,
        ),
        { field, operator: "eq", value: placement.value! },
      ];
      items.push({
        ...source,
        ...placement,
        id: key,
        width: placement.width ?? source.width!,
        height: placement.height ?? source.height!,
        overrides,
      });
      created.push(key);
    }
  }
  if (new Set(items.map((i) => i.id)).size !== items.length)
    throw new Error("Duplicate dashboard item id");
  // Every command that writes an item passes here, so none can store a sort
  // override the tile cannot run.  A longer list saved before this rule stays
  // readable: rejecting it would also refuse an unrelated move or resize of
  // that dashboard, so only a list this command added or changed is refused.
  for (const item of items) {
    const sorts = tileSorts(item);
    if (!sorts || sorts.length <= 1) continue;
    const saved = (row.layout ?? []).find((stored) => stored.id === item.id);
    if (!saved || stable(tileSorts(saved)) !== stable(sorts))
      throw new Error(tileSortKeyLimit(sorts.length));
  }
  const state = clean(
    parseStoredDashboardState({ layout: items, controls: row.controls }, p),
  );
  row.layout = state.items as unknown as ObjectValue[];
  return p === "fanOutDashboardItemsCmd" ? { ok: true, created } : { ok: true };
}
/**
 * What a delete took with it, or, for an `ifUnused` delete that found the node
 * in use, what is built on it. Nothing is changed in the second case.
 */
type Removal =
  | { orphaned: ObjectValue[]; removedTiles: ObjectValue[] }
  | { usedBy: ObjectValue[] };
/**
 * Deletes a node and what it owns. Everything is read from the graph the batch
 * runs against, so the answer to "what else is built on this" is the one that
 * holds when the batch commits, not the one a client held when it planned the
 * delete.
 *
 * A deleted chart takes its tiles off every report: a tile cannot outlive the
 * chart it shows. Insights built on a deleted table or insight are left in
 * place and reported as orphaned.
 */
async function removeNode(
  graph: Graph,
  table: ArtifactTable,
  id: string,
  ifUnused: boolean,
): Promise<Removal> {
  const row = await graph.get(table, id),
    deletedTables = new Set<string>(),
    deletedViz = new Set<string>(),
    orphaned: ObjectValue[] = [];
  if (table === "dataSources")
    for (const item of await graph.scan("dataTables", { dataSourceId: id }))
      deletedTables.add(item.id);
  if (table === "dataTables") deletedTables.add(id);
  if (table === "visualizations") deletedViz.add(id);
  if (table === "insights")
    for (const item of await graph.scan("visualizations", { insightId: id }))
      deletedViz.add(item.id);
  const dependents =
    deletedTables.size || table === "insights"
      ? await graph.scan("insights")
      : [];
  for (const insight of dependents) {
    if (table === "insights" && insight.id === id) continue;
    const def = definition(insight),
      source = record(def.source);
    if (
      deletedTables.has(String(source.sourceId)) ||
      (table === "insights" && source.sourceId === id) ||
      objects(def.joins ?? [], "joins").some((j) =>
        deletedTables.has(String(j.rightTableId)),
      )
    )
      orphaned.push({ id: insight.id, kind: "insight" });
  }
  // Only a chart tile shows its chart. A text item can carry a stale
  // visualizationId, and must not lose its content to a chart delete.
  const showsDeletedChart = (item: ObjectValue) =>
    item.type === "visualization" &&
    deletedViz.has(String(item.visualizationId));
  const tiled = deletedViz.size
    ? (await graph.scan("dashboards")).filter((dashboard) =>
        dashboard.layout?.some(showsDeletedChart),
      )
    : [];
  if (ifUnused) {
    const others = (keys: Set<string>, owner: ArtifactTable) =>
      [...keys]
        .filter((key) => table !== owner || key !== id)
        .map((key) => ({ id: key, kind: artifactKinds[owner] }));
    const usedBy = [
      ...others(deletedTables, "dataTables"),
      ...others(deletedViz, "visualizations"),
      ...orphaned,
      ...tiled.map((dashboard) => ({ id: dashboard.id, kind: "dashboard" })),
    ];
    if (
      usedBy.length ||
      ((table === "dataTables" || table === "insights") &&
        (await graph.hasHiddenDependent(id)))
    )
      return { usedBy };
  }
  const removedTiles: ObjectValue[] = [];
  for (const dashboard of tiled) {
    const layout = dashboard.layout ?? [];
    for (const item of layout.filter(showsDeletedChart))
      removedTiles.push({ dashboardId: dashboard.id, itemId: item.id! });
    dashboard.layout = layout.filter((item) => !showsDeletedChart(item));
  }
  // Frames are reached only through their owner indexes, never by scanning the
  // table: a frame belongs to an insight (insightId), a data source (sourceId),
  // or a data table (definitionId), or is pointed at by a table (dataFrameId).
  // The whole batch shares one frame budget; what it has no room for is
  // reclaimed after the delete commits.
  const frames = new Map<string, ArtifactRow>();
  const budget = graph.frameBudget;
  const take = (frame: ArtifactRow) => {
    if (budget.frames <= 0 || frames.has(frame.id)) return;
    budget.frames--;
    frames.set(frame.id, frame);
  };
  const collect = async (where: Where) => {
    if (budget.frames <= 0) return;
    (await graph.oldestFrames(where, budget.frames)).forEach(take);
  };
  if (table === "insights") await collect({ insightId: id });
  if (table === "dataSources") await collect({ sourceId: id });
  for (const key of deletedTables) {
    await collect({ definitionId: key });
    const linked = (await graph.get("dataTables", key)).dataFrameId;
    if (!linked || frames.has(linked)) continue;
    if (budget.frames <= 0) {
      graph.deferredFrames.add(linked);
      continue;
    }
    const frame = await graph.find("dataFrames", linked);
    if (frame) take(frame);
  }
  for (const frame of frames.values()) {
    if (
      !frame.storage ||
      typeof frame.storage !== "object" ||
      Array.isArray(frame.storage) ||
      frame.storage.type !== "file"
    )
      throw new Error("Legacy browser DataFrames are not supported");
    const outside = (
      await graph.scan("dataTables", { dataFrameId: frame.id })
    ).some((t) => !deletedTables.has(t.id));
    if (!outside) graph.delete("dataFrames", frame.id);
  }
  for (const key of deletedTables) graph.delete("dataTables", key);
  for (const key of deletedViz) graph.delete("visualizations", key);
  graph.delete(table, row.id);
  return { orphaned, removedTiles };
}
