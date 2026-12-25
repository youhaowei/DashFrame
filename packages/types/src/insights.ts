import type { Field } from "./field";
import type { DateTransform } from "./encoding-helpers";
import type { InsightMetric } from "./metric";
import type { UUID } from "./uuid";

// ============================================================================
// Insight Types
// ============================================================================

/**
 * Filter predicate for insights.
 *
 * `field` is the source column name (matches `Field.columnName ?? Field.name`).
 *
 * Operator notes:
 * - `between`: inclusive range check. `value` must be `{ low: unknown; high: unknown }`.
 *   Use this for date ranges and numeric ranges — a single filter, not two.
 * - `in`: membership check. `value` must be an array.
 * - All other operators: `value` is a scalar.
 */
export interface InsightFilter {
  /**
   * Stable identity for a filter predicate. Optional because filters created
   * via the API/agent path may omit it; the UI generates one on add and
   * preserves it across persistence round-trips so concurrent subscription
   * updates can't misroute an in-flight edit to the wrong predicate.
   */
  id?: string;
  field: string;
  operator:
    | "eq"
    | "ne"
    | "gt"
    | "gte"
    | "lt"
    | "lte"
    | "contains"
    | "in"
    | "between";
  value: unknown;
}

/** Value shape for the `between` operator — inclusive on both bounds. */
export interface InsightFilterBetweenValue {
  low: unknown;
  high: unknown;
}

/**
 * Sort order for insights.
 */
export interface InsightPivotValue {
  fieldId: string;
  value: string | number | boolean | null;
}

export interface InsightSort {
  field: string;
  direction: "asc" | "desc";
  /** Exact pivot cell used to rank complete pivot rows. */
  pivotValues?: InsightPivotValue[];
}

/**
 * Join configuration for insights.
 * Simple single-key joins. Complex conditions can be added later if needed.
 */
export interface InsightJoinConfig {
  type: "inner" | "left" | "right" | "full";
  rightTableId: UUID;
  leftKey: string;
  rightKey: string;
}

/** Polymorphic upstream for an Insight. */
export type InsightSource =
  | { sourceType: "dataTable"; sourceId: UUID }
  | { sourceType: "insight"; sourceId: UUID };

export type DateGrain = "day" | "week" | "month" | "quarter" | "year";

/** Transient chart grouping over a canonical report cohort. Never persisted. */
export interface InsightPresentation {
  dimensions: UUID[];
  transforms?: Record<UUID, DateTransform>;
}

export type RelativeDateRange =
  | { readonly type: "this_month" }
  | { readonly type: "previous_month" }
  | { readonly type: "this_quarter" }
  | { readonly type: "previous_quarter" }
  | { readonly type: "this_year" }
  | { readonly type: "previous_year" }
  | { readonly type: "last_complete_days"; readonly count: number }
  | { readonly type: "last_complete_weeks"; readonly count: number }
  | { readonly type: "last_complete_months"; readonly count: number }
  | { readonly type: "month_to_date" }
  | { readonly type: "year_to_date" };

/** Query shaping shared by every presentation of a saved Insight. */
export interface InsightReporting {
  comparison?: "previous_period" | "previous_year";
  /** Measures emitted in results; omitted emits all. Dependencies remain available. */
  measureIds?: UUID[];
  /** Source date field and a UTC range, resolved once per report execution. */
  dateRange?: {
    fieldId: UUID;
    range: RelativeDateRange | { type: "absolute"; start: string; end: string };
  };
  /** Calendar grouping in UTC; weeks begin Monday. Keys are selected field IDs. */
  dateGrains?: Record<UUID, DateGrain>;
  /** Selected dimensions presented as pivot columns rather than rows. */
  pivotFields?: UUID[];
  /** Recompute row, column, and grand totals from contributing source rows. */
  totals?: boolean;
  /** Rank a dimension over the filtered source before splitting by other dimensions. */
  topN?: {
    fieldId: UUID;
    measureId: UUID;
    count: number;
    direction: "asc" | "desc";
  };
  /** Maximum groups displayed after aggregate filtering and sorting. */
  limit?: number;
}

/**
 * Insight - A configured data view/query.
 *
 * Insights define:
 * - Which table to query
 * - Which fields to include
 * - Which metrics to compute
 * - Filters, sorts, joins
 *
 * Results compute live/on-demand via DuckDB. Successful runs may durably
 * materialize immutable frames, but there is no completed-result reuse cache.
 */
export interface Insight {
  id: UUID;
  name: string;
  /** Authoritative upstream DataTable or Insight. */
  source: InsightSource;
  /** Selected field IDs */
  selectedFields: UUID[];
  /** Metrics to compute */
  metrics: InsightMetric[];
  /** Optional filters */
  filters?: InsightFilter[];
  /** Optional sorts */
  sorts?: InsightSort[];
  /** Optional joins */
  joins?: InsightJoinConfig[];
  /** Explicit, saved runtime surface. Omitted means the Insight is immutable at run time. */
  runtimeControls?: InsightRuntimeDeclaration;
  reporting?: InsightReporting;
  createdAt: number;
  updatedAt?: number;
}

/** A client-safe, unsaved definition accepted by the live fetch surface. */
export type InsightFetchDefinition = Pick<
  Insight,
  "selectedFields" | "metrics" | "filters" | "sorts" | "joins" | "reporting"
> & {
  /**
   * Execution source id: a DataTable id for table sources or an Insight id for
   * composed sources. Branch on the source type before resolving it. Not persisted.
   */
  baseTableId: UUID;
};

/**
 * Values which may vary when running a saved Insight. Filter keys are stable
 * external control keys mapped to saved filter ids; the saved filter remains
 * the authority for field, operator, default, and type.
 */
export interface InsightRuntimeDeclaration {
  /**
   * Fields and measures a viewer may turn on or off. The rest of the saved
   * selection is fixed and stays in every run; `maxSelected` caps only the
   * viewer's picks, not the whole selection.
   */
  dimensions?: { allowedIds: UUID[]; maxSelected: number };
  measures?: { allowedIds: UUID[]; maxSelected: number };
  filters?: Array<{
    key: string;
    filterId: string;
    label: string;
    required?: boolean;
    allowClear?: boolean;
  }>;
  sort?: { allowedFieldIds: UUID[]; maxKeys: number };
  limit?: { min: number; max: number };
}

/** Values that an invocation may supply for a saved runtime declaration. */
export interface InsightRuntimeInput {
  dimensions?: UUID[];
  measures?: UUID[];
  /** A null value requests an explicit clear when the saved declaration allows it. */
  filters?: Record<string, unknown>;
  sort?: Array<{ fieldId: UUID; direction: "asc" | "desc" }>;
  limit?: number;
}

/** Exact DataTable publication identity, including refreshes to retained frames. */
export interface InsightSourceGeneration {
  tableId: UUID;
  dataFrameId: UUID;
  lastFetchedAt: number;
}

/** Server-minted, row-free metadata for a successfully materialized fetch. */
export interface InsightFetchReady {
  status: "ready";
  dataFrameId: UUID;
  schema: readonly { id: UUID; name: string; type: string }[];
  rowCount: number;
  /** Rows the whole result has, when the frame holds only a sample of them. */
  totalRowCount?: number;
  definitionFingerprint: string;
  provenance: { connectorKind: string; bindingVersion: string };
  fetchedAt: number;
  /** Exact server-published source pointers for suppressing only this operation's invalidation. */
  sourceGenerations?: readonly InsightSourceGeneration[];
}

/** Metadata for a previously successful frame retained after a failed refresh. */
export type InsightFetchStale = Omit<InsightFetchReady, "status"> & {
  stale: true;
};

/** Safe, localizable fetch failure. Diagnostics never contain connector data. */
export interface InsightFetchFailed {
  status: "failed";
  code: string;
  message: string;
  retryable: boolean;
  diagnosticId: string;
  lastSuccessful?: InsightFetchStale;
  /** Exact source pointers published before a later stage failed. */
  sourceGenerations?: readonly InsightSourceGeneration[];
}

export type InsightFetchResult = InsightFetchReady | InsightFetchFailed;

/**
 * The configuration fields that distinguish a user-modified insight from an
 * unmodified auto-draft. Structural subset satisfied by both {@link Insight}
 * (renderer) and the server-side insight definition.
 */
export interface InsightDraftShape {
  selectedFields?: readonly unknown[];
  metrics?: readonly unknown[];
  filters?: readonly unknown[];
  sorts?: readonly unknown[];
  joins?: readonly unknown[];
}

/**
 * Returns true when an insight has no user modifications: no selected fields,
 * no metrics, no filters, no sorts, and no joins. These are auto-drafts that
 * are safe to reuse rather than accumulate as duplicates.
 *
 * Single source of truth for the unmodified-draft definition, imported by both
 * the renderer dedup hook and the server-side dedup gate so the predicate can
 * never drift between them.
 */
export function isUnmodifiedDraft(insight: InsightDraftShape): boolean {
  return (
    (insight.selectedFields?.length ?? 0) === 0 &&
    (insight.metrics?.length ?? 0) === 0 &&
    (insight.filters?.length ?? 0) === 0 &&
    (insight.sorts?.length ?? 0) === 0 &&
    (insight.joins?.length ?? 0) === 0
  );
}

/**
 * Viewer choices name the fields or measures a viewer may turn on or off.
 * Everything else the saved insight shows is fixed: it stays in every
 * viewer's result, and a runtime selection must keep it. Shared by the
 * runtime controls and the server check so the two can never disagree.
 */
export function fixedRuntimeIds(
  saved: Pick<
    Insight,
    "selectedFields" | "metrics" | "reporting" | "runtimeControls"
  >,
  kind: "dimensions" | "measures",
): UUID[] {
  const control = saved.runtimeControls?.[kind];
  // Without a declaration a viewer can change nothing, so nothing is marked
  // fixed either; the host refuses any selection for that kind.
  if (!control) return [];
  const optional = new Set(control.allowedIds);
  const shown =
    kind === "dimensions"
      ? saved.selectedFields
      : (saved.reporting?.measureIds ??
        saved.metrics.map((metric) => metric.id));
  return shown.filter((id) => !optional.has(id));
}

/** Why the host refuses a runtime filter value, as the code it throws. */
export type RuntimeFilterValueProblem =
  | "RUNTIME_FILTER_REQUIRED"
  | "RUNTIME_FILTER_CLEAR_NOT_ALLOWED"
  | "RUNTIME_FILTER_VALUE_INVALID";

/**
 * Why the host would refuse `value` for a declared runtime filter, or
 * undefined when it runs it.  `null` clears the filter.  Any other value has
 * to keep the saved filter's shape: a list of its scalar kinds for `in`, a
 * `{ low, high }` range of the same kinds for `between`, and otherwise one
 * scalar of the saved value's kind (a string for `contains`).
 *
 * Shared by the host, which runs the value, the tile runtime, which ignores an
 * override the host would refuse, and the override command, which refuses to
 * save one, so the three cannot disagree.
 */
export function runtimeFilterValueProblem(
  control: { required?: boolean; allowClear?: boolean },
  filter: Pick<InsightFilter, "operator" | "value"> | undefined,
  value: unknown,
): RuntimeFilterValueProblem | undefined {
  if (value === null) {
    if (control.required) return "RUNTIME_FILTER_REQUIRED";
    return control.allowClear ? undefined : "RUNTIME_FILTER_CLEAR_NOT_ALLOWED";
  }
  return filter && runtimeFilterValueIsValid(filter, value)
    ? undefined
    : "RUNTIME_FILTER_VALUE_INVALID";
}

type JsonScalar = string | number | boolean;

function runtimeFilterValueIsValid(
  filter: Pick<InsightFilter, "operator" | "value">,
  runtimeValue: unknown,
): boolean {
  const savedValue = literalOperand(filter.value);
  if (filter.operator === "in") {
    if (!Array.isArray(savedValue) || !Array.isArray(runtimeValue))
      return false;
    if (!savedValue.every(isJsonScalar) || !runtimeValue.every(isJsonScalar))
      return false;
    const savedKinds = new Set(savedValue.map((value) => typeof value));
    return (
      savedKinds.size > 0 &&
      runtimeValue.every((value) => savedKinds.has(typeof value))
    );
  }
  if (filter.operator === "between") {
    if (!isExactRange(savedValue) || !isExactRange(runtimeValue)) return false;
    return (
      typeof savedValue.low === typeof runtimeValue.low &&
      typeof savedValue.high === typeof runtimeValue.high
    );
  }
  if (!isJsonScalar(savedValue) || !isJsonScalar(runtimeValue)) return false;
  if (filter.operator === "contains" && typeof savedValue !== "string")
    return false;
  return typeof savedValue === typeof runtimeValue;
}

/** A saved operand stored as `{ kind: "value", v }` holds its literal in `v`. */
export function literalOperand(value: unknown): unknown {
  if (isRecord(value) && value.kind === "value" && Object.hasOwn(value, "v"))
    return value.v;
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isExactRange(
  value: unknown,
): value is { low: JsonScalar; high: JsonScalar } {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length === 2 &&
    keys.includes("low") &&
    keys.includes("high") &&
    isJsonScalar(value.low) &&
    isJsonScalar(value.high)
  );
}

function isJsonScalar(value: unknown): value is JsonScalar {
  return (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/**
 * CompiledInsight - An Insight with all IDs resolved to actual entities.
 *
 * This is a "denormalized" view of an Insight where:
 * - selectedFields (UUIDs) → dimensions (resolved Field objects)
 * - metrics remain as InsightMetric (already self-contained with name)
 *
 * Use this when you need the actual field data without additional lookups.
 */
export interface CompiledInsight {
  id: UUID;
  name: string;
  /** Resolved dimension fields (from selectedFields) */
  dimensions: Field[];
  /** Metrics to compute (already contains name for display) */
  metrics: InsightMetric[];
  /** Optional filters */
  filters?: InsightFilter[];
  /** Optional sorts */
  sorts?: InsightSort[];
}
