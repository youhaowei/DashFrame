/** Closed server-side contract for materialized live Insight fetches. */
import { REST_FAILURES } from "@dashframe/connector-rest/src/failures";
import { fieldIdToColumnAlias, metricIdToColumnAlias } from "@dashframe/engine";
import type {
  Insight,
  InsightFetchResult,
  InsightPresentation,
  InsightRuntimeInput,
  MeasureContract,
  MeasureExpression,
  UUID,
} from "@dashframe/types";
import { reportingSchema } from "@dashframe/convex-backend/codecs";
import {
  AGGREGATIONS,
  CONNECTOR_SIGN_IN_EXPIRED,
  fixedRuntimeIds,
  isMeasureContract,
  isMeasureExpression,
  measureContractProblem,
  runtimeFilterValueProblem,
} from "@dashframe/types";
import { createHash } from "node:crypto";
import { z } from "zod";

import type { HostContext } from "./context";
import { hostOperation } from "./operation";
import type {
  EffectiveInsightDefinition,
  MaterializationTarget,
} from "./data-fetch/materializer";
import {
  PublishedSourceMaterializationError,
  trustedPublishedSourceGenerations,
} from "./data-fetch/published-source-error";
import { InvalidInsightReferenceError } from "./data-fetch/references";
import { staleFrameMetadata } from "./data-fetch/publisher";
import { decodeInsight, type InsightRow, type InsightSource } from "./insights";

export type { EffectiveInsightDefinition } from "./data-fetch/materializer";

/** Exact effective invocation identity used by publication and stale fallback. */
export function fingerprintEffectiveInsight(
  insight: EffectiveInsightDefinition,
): string {
  return createHash("sha256").update(JSON.stringify(insight)).digest("hex");
}

export function compatibleInsightFingerprints(
  insight: EffectiveInsightDefinition,
): string[] {
  const current = fingerprintEffectiveInsight(insight);
  if (insight.source?.sourceType !== "dataTable") return [current];
  const { source: _source, ...legacy } = insight;
  return [current, fingerprintEffectiveInsight(legacy)];
}

const RUNTIME_FAILURE_CODES = new Set([
  "RUNTIME_SELECTION_NOT_ALLOWED",
  "RUNTIME_SELECTION_EMPTY",
  "RUNTIME_FILTER_NOT_DECLARED",
  "RUNTIME_FILTER_KEY_DUPLICATE",
  "RUNTIME_FILTER_DECLARATION_INVALID",
  "RUNTIME_FILTER_REQUIRED",
  "RUNTIME_FILTER_CLEAR_NOT_ALLOWED",
  "RUNTIME_FILTER_VALUE_INVALID",
  "RUNTIME_SORT_NOT_DECLARED",
  "RUNTIME_SORT_MAX_KEYS",
  "RUNTIME_SORT_FIELD_NOT_ALLOWED",
  "RUNTIME_SORT_REFERENCE_AMBIGUOUS",
  "RUNTIME_SORT_REFERENCE_INVALID",
  "RUNTIME_LIMIT_REQUIRES_SORT",
  "RUNTIME_TOPN_MEASURE_NOT_ADDITIVE",
  "RUNTIME_PRESENTATION_NOT_ALLOWED",
  "RUNTIME_LIMIT_OUT_OF_RANGE",
]);

const filterSchema = z.object({
  id: z.string().optional(),
  field: z.string().min(1),
  operator: z.enum([
    "eq",
    "ne",
    "gt",
    "gte",
    "lt",
    "lte",
    "contains",
    "in",
    "between",
  ]),
  value: z.unknown(),
});
const definitionSchema = z
  .object({
    baseTableId: z.string().min(1),
    selectedFields: z.array(z.string().min(1)),
    reporting: reportingSchema.optional(),
    metrics: z.array(
      z
        .object({
          id: z.string(),
          name: z.string(),
          sourceTable: z.string(),
          columnName: z.string().optional(),
          expression: z
            .custom<MeasureExpression>(isMeasureExpression)
            .optional(),
          // The same contract a saved metric carries, so a preview aggregates
          // the way the saved chart will.
          contract: z.custom<MeasureContract>(isMeasureContract).optional(),
          filters: z
            .array(
              filterSchema.extend({
                value: z.union([
                  z.string(),
                  z.number().finite(),
                  z.boolean(),
                  z.null(),
                  z.array(
                    z.union([
                      z.string(),
                      z.number().finite(),
                      z.boolean(),
                      z.null(),
                    ]),
                  ),
                  z.object({
                    low: z.union([z.string(), z.number().finite()]),
                    high: z.union([z.string(), z.number().finite()]),
                  }),
                ]),
              }),
            )
            .optional(),
          format: z
            .object({
              style: z.enum(["number", "currency", "percent"]),
              decimals: z.number().int().min(0).max(20).optional(),
              currency: z
                .string()
                .regex(/^[A-Z]{3}$/)
                .optional(),
            })
            .optional(),
          aggregation: z.enum(AGGREGATIONS),
        })
        .superRefine((metric, ctx) => {
          const problem = measureContractProblem(metric);
          if (problem) ctx.addIssue({ code: "custom", message: problem });
        }),
    ),
    filters: z.array(filterSchema).optional(),
    sorts: z
      .array(
        z
          .object({
            field: z.string(),
            direction: z.enum(["asc", "desc"]),
            pivotValues: z
              .array(
                z
                  .object({
                    fieldId: z.string(),
                    value: z.union([
                      z.string(),
                      z.number().finite(),
                      z.boolean(),
                      z.null(),
                    ]),
                  })
                  .strict(),
              )
              .optional(),
          })
          .strict(),
      )
      .optional(),
    joins: z
      .array(
        z.object({
          type: z.enum(["inner", "left", "right", "full"]),
          rightTableId: z.string(),
          leftKey: z.string(),
          rightKey: z.string(),
        }),
      )
      .optional(),
  })
  .strict();
const runtimeSchema = z
  .object({
    // A selection is the saved fixed ids plus up to 16 viewer picks; the
    // semantic check below enforces the exact bound.
    dimensions: z.array(z.string().min(1)).max(256).optional(),
    measures: z.array(z.string().min(1)).min(1).max(256).optional(),
    filters: z.record(z.string(), z.unknown()).optional(),
    sort: z
      .array(
        z.object({ fieldId: z.string(), direction: z.enum(["asc", "desc"]) }),
      )
      .max(1)
      .optional(),
    limit: z.number().int().positive().optional(),
  })
  .strict();
export const dateTransformSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("temporal"),
      aggregation: z.enum([
        "none",
        "yearMonthDay",
        "yearWeek",
        "yearMonth",
        "year",
      ]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("categorical"),
      groupBy: z.enum(["monthName", "dayOfWeek", "quarter"]),
    })
    .strict(),
]);
export const insightPresentationSchema = z
  .object({
    dimensions: z
      .array(z.string().min(1))
      .max(16)
      .refine((dimensions) => new Set(dimensions).size === dimensions.length),
    transforms: z.record(z.string().min(1), dateTransformSchema).optional(),
  })
  .strict();

/** Implementations must atomically persist a new immutable DataFrame before ready. */
export type LiveFetchExecutor = (args: {
  context: HostContext;
  insight: EffectiveInsightDefinition;
  target: MaterializationTarget;
}) => Promise<InsightFetchResult>;

type RuntimeFilterControl = NonNullable<
  NonNullable<Insight["runtimeControls"]>["filters"]
>[number];

function declaredRuntimeFilters(
  saved: Insight,
): Map<string, RuntimeFilterControl> {
  const controls = new Map<string, RuntimeFilterControl>();
  const targetFilterIds = new Set<string>();
  const savedFilterIds = new Map<string, number>();
  for (const filter of saved.filters ?? []) {
    if (filter.id) {
      savedFilterIds.set(filter.id, (savedFilterIds.get(filter.id) ?? 0) + 1);
    }
  }
  for (const control of saved.runtimeControls?.filters ?? []) {
    if (control.required && control.allowClear) {
      throw new Error("RUNTIME_FILTER_DECLARATION_INVALID");
    }
    if (controls.has(control.key))
      throw new Error("RUNTIME_FILTER_KEY_DUPLICATE");
    if (
      targetFilterIds.has(control.filterId) ||
      savedFilterIds.get(control.filterId) !== 1
    ) {
      throw new Error("RUNTIME_FILTER_DECLARATION_INVALID");
    }
    controls.set(control.key, control);
    targetFilterIds.add(control.filterId);
  }
  return controls;
}

function applyRuntimeFilters(
  definition: EffectiveInsightDefinition,
  saved: Insight,
  runtime: InsightRuntimeInput | undefined,
): void {
  const values = runtime?.filters ?? {};
  const controls = declaredRuntimeFilters(saved);
  for (const key of Object.keys(values)) {
    if (!controls.has(key)) throw new Error("RUNTIME_FILTER_NOT_DECLARED");
  }
  for (const control of controls.values()) {
    applyRuntimeFilter(definition, saved, control, values);
  }
}

function applyRuntimeFilter(
  definition: EffectiveInsightDefinition,
  saved: Insight,
  control: RuntimeFilterControl,
  values: Record<string, unknown>,
): void {
  const hasValue = Object.hasOwn(values, control.key);
  const value = values[control.key];
  if (!hasValue) {
    if (control.required) throw new Error("RUNTIME_FILTER_REQUIRED");
    return;
  }
  const savedFilter = saved.filters?.find(
    (candidate) => candidate.id === control.filterId,
  );
  const problem = runtimeFilterValueProblem(control, savedFilter, value);
  if (problem) throw new Error(problem);
  if (value === null) {
    definition.filters = definition.filters?.filter(
      (candidate) => candidate.id !== control.filterId,
    );
    return;
  }
  definition.filters = definition.filters?.map((candidate) =>
    candidate.id === control.filterId ? { ...candidate, value } : candidate,
  );
}

function applyRuntimeSort(
  definition: EffectiveInsightDefinition,
  saved: Insight,
  runtime: InsightRuntimeInput | undefined,
): void {
  if (!runtime?.sort) return;
  definition.runtimeSortOverride = true;
  const control = saved.runtimeControls?.sort;
  if (!control) throw new Error("RUNTIME_SORT_NOT_DECLARED");
  if (control.maxKeys !== 1 || runtime.sort.length > control.maxKeys) {
    throw new Error("RUNTIME_SORT_MAX_KEYS");
  }
  if (
    runtime.sort.some((sort) => !control.allowedFieldIds.includes(sort.fieldId))
  ) {
    throw new Error("RUNTIME_SORT_FIELD_NOT_ALLOWED");
  }
  if (
    runtime.sort.some(
      (sort) =>
        !definition.selectedFields.includes(sort.fieldId) &&
        !saved.metrics.some((metric) => metric.id === sort.fieldId),
    )
  ) {
    throw new Error("RUNTIME_SORT_FIELD_NOT_ALLOWED");
  }
  definition.sorts = runtime.sort.map((sort) => {
    const metric = saved.metrics.some(
      (candidate) => candidate.id === sort.fieldId,
    );
    const field = metric
      ? metricIdToColumnAlias(sort.fieldId)
      : fieldIdToColumnAlias(sort.fieldId);
    if (!metric || !definition.reporting?.pivotFields?.length)
      return { field, direction: sort.direction };
    const pivotFields = definition.reporting.pivotFields;
    const savedPivot = saved.sorts?.find((candidate) => {
      if (
        candidate.field !== sort.fieldId &&
        candidate.field !== metricIdToColumnAlias(sort.fieldId)
      )
        return false;
      const tupleFields = candidate.pivotValues?.map((value) => value.fieldId);
      return (
        tupleFields?.length === pivotFields.length &&
        new Set(tupleFields).size === tupleFields.length &&
        pivotFields.every((id) => tupleFields.includes(id))
      );
    });
    return {
      field,
      direction: sort.direction,
      ...(savedPivot?.pivotValues && {
        pivotValues: savedPivot.pivotValues,
      }),
    };
  });
}

function applyRuntimeLimit(
  definition: EffectiveInsightDefinition,
  saved: Insight,
  runtime: InsightRuntimeInput | undefined,
): void {
  if (runtime?.limit === undefined) return;
  const control = saved.runtimeControls?.limit;
  if (!control || runtime.limit < control.min || runtime.limit > control.max) {
    throw new Error("RUNTIME_LIMIT_OUT_OF_RANGE");
  }
  definition.limit = runtime.limit;
}

function markChangedRuntimeDimensions(
  definition: EffectiveInsightDefinition,
  saved: Insight,
  ids: readonly string[],
): void {
  if (
    ids.length !== saved.selectedFields.length ||
    ids.some((id, index) => id !== saved.selectedFields[index])
  ) {
    definition.runtimeDimensionsChanged = true;
  }
}

/**
 * A viewer may hide every field only when a metric is left to show. With
 * neither, the query has no columns of its own and the SQL builder answers
 * with every raw row of the table.
 */
function requireFieldWithoutMetrics(
  saved: Insight,
  ids: readonly string[],
): void {
  if (!ids.length && !saved.metrics.length)
    throw new Error("RUNTIME_SELECTION_EMPTY");
}

function applyRuntimeSelections(
  definition: EffectiveInsightDefinition,
  saved: Insight,
  runtime: InsightRuntimeInput | undefined,
): void {
  for (const kind of ["dimensions", "measures"] as const) {
    const ids = runtime?.[kind];
    if (ids === undefined) continue;
    const control = saved.runtimeControls?.[kind];
    // Only viewer choices may come and go; the rest of the saved selection
    // must stay in every runtime request.
    const fixed = fixedRuntimeIds(saved, kind);
    const optional = ids.filter((id) => !fixed.includes(id));
    if (
      !control ||
      optional.length > control.maxSelected ||
      new Set(ids).size !== ids.length ||
      fixed.some((id) => !ids.includes(id)) ||
      optional.some((id) => !control.allowedIds.includes(id)) ||
      (kind === "measures" &&
        (ids.length === 0 ||
          ids.some((id) => !saved.metrics.some((metric) => metric.id === id))))
    )
      throw new Error("RUNTIME_SELECTION_NOT_ALLOWED");
    if (kind === "measures") {
      definition.reporting = { ...definition.reporting, measureIds: [...ids] };
    } else {
      requireFieldWithoutMetrics(saved, ids);
      markChangedRuntimeDimensions(definition, saved, ids);
      definition.selectedFields = [...ids];
      const reporting = { ...definition.reporting };
      reporting.pivotFields = reporting.pivotFields?.filter((id) =>
        ids.includes(id),
      );
      if (reporting.topN && !ids.includes(reporting.topN.fieldId))
        delete reporting.topN;
      definition.reporting = reporting;
    }
  }
}

/** The saved definition as it runs with no viewer input. */
function savedInsightDefinition(saved: Insight): EffectiveInsightDefinition {
  return {
    baseTableId: saved.source.sourceId,
    selectedFields: saved.selectedFields,
    metrics: saved.metrics,
    filters: saved.filters,
    sorts: saved.sorts,
    joins: saved.joins,
    source: saved.source,
    reporting: saved.reporting,
    limit: saved.reporting?.limit,
  };
}

export function applyInsightRuntime(
  saved: Insight,
  runtime: InsightRuntimeInput | undefined,
): EffectiveInsightDefinition {
  const definition = savedInsightDefinition(saved);
  applyRuntimeSelections(definition, saved, runtime);
  applyRuntimeFilters(definition, saved, runtime);
  applyRuntimeSort(definition, saved, runtime);
  applyRuntimeLimit(definition, saved, runtime);
  return definition;
}

/** Result columns, and source column names, that an agent may not read. */
export type HeldColumns = { columnIds: string[]; names: string[] };

/**
 * The same query without held columns, or `undefined` when none can simply be
 * left out: nothing would remain, or a row limit would keep arbitrary rows.
 */
export function withoutHeldColumns(
  insight: EffectiveInsightDefinition,
  { columnIds, names }: HeldColumns,
): EffectiveInsightDefinition | undefined {
  const held = new Set([...columnIds, ...names]);
  const isHeld = (reference: string) =>
    held.has(reference) ||
    held.has(fieldIdToColumnAlias(reference)) ||
    held.has(metricIdToColumnAlias(reference));
  const selectedFields = insight.selectedFields.filter((id) => !isHeld(id));
  const sorts = insight.sorts?.filter(
    ({ field, pivotValues }) =>
      !isHeld(field) && !pivotValues?.some(({ fieldId }) => isHeld(fieldId)),
  );
  const sortsDropped = sorts?.length !== insight.sorts?.length;
  const limited =
    insight.limit !== undefined || insight.reporting?.limit !== undefined;
  if (
    insight.presentation ||
    (!selectedFields.length && !insight.metrics.length) ||
    (selectedFields.length === insight.selectedFields.length &&
      !sortsDropped) ||
    (sortsDropped && limited)
  )
    return undefined;
  const { reporting } = insight;
  return {
    ...insight,
    selectedFields,
    ...(sorts ? { sorts } : {}),
    ...(reporting?.pivotFields
      ? {
          reporting: {
            ...reporting,
            pivotFields: reporting.pivotFields.filter((id) => !isHeld(id)),
          },
        }
      : {}),
  };
}

const heldColumnsSchema = z.custom<HeldColumns>().optional();
const NOTHING_LEFT_OUT = "The query can't run without the held columns.";

function applyInsightPresentation(
  definition: EffectiveInsightDefinition,
  presentation: InsightPresentation | undefined,
): void {
  if (!presentation) return;
  const requested = new Set(presentation.dimensions);
  if (
    presentation.dimensions.some(
      (dimension) => !definition.selectedFields.includes(dimension),
    ) ||
    Object.keys(presentation.transforms ?? {}).some(
      (dimension) => !requested.has(dimension),
    )
  ) {
    throw new Error("RUNTIME_PRESENTATION_NOT_ALLOWED");
  }
  definition.presentation = presentation;
}

function failed(
  code: string,
  message: string,
  retryable = false,
): InsightFetchResult {
  return {
    status: "failed",
    code,
    message,
    retryable,
    diagnosticId: crypto.randomUUID(),
  };
}

const SNAPSHOT_BUDGET_MESSAGE =
  "The snapshot exceeded its transfer or storage budget.";

/** Named host failures. Unknown provider text falls through to the caller fallback. */
const NAMED_FETCH_FAILURES: Record<
  string,
  { message: string; retryable?: boolean }
> = {
  SOURCE_RESULT_TOO_LARGE: {
    message:
      "The data exceeds this host's byte budget. Narrow the source report and retry.",
  },
  ...Object.fromEntries(
    Object.entries(REST_FAILURES).map(([code, message]) => [code, { message }]),
  ),
  FETCH_BUSY: {
    message: "Another snapshot is being materialized. Retry when it finishes.",
    retryable: true,
  },
  FETCH_DEADLINE_EXCEEDED: {
    message: "The snapshot exceeded its time budget.",
    retryable: true,
  },
  FETCH_BATCH_BYTES_EXCEEDED: { message: SNAPSHOT_BUDGET_MESSAGE },
  FETCH_BYTE_BUDGET_EXCEEDED: { message: SNAPSHOT_BUDGET_MESSAGE },
  FETCH_STORAGE_BUDGET_EXCEEDED: { message: SNAPSHOT_BUDGET_MESSAGE },
  RUNTIME_SELECTION_EMPTY: {
    message:
      "This chart has no metrics, so it needs at least one field. Choose a field.",
  },
  RUNTIME_SORT_REFERENCE_AMBIGUOUS: {
    message:
      "The saved sort matches more than one field. Choose the sort field again.",
  },
  RUNTIME_SORT_REFERENCE_INVALID: {
    message:
      "The saved sort field is no longer available. Choose another sort field.",
  },
  RUNTIME_LIMIT_REQUIRES_SORT: {
    message:
      "The selected dimensions removed the sort required by the row limit. Choose another sort or remove the limit.",
  },
  RUNTIME_TOPN_MEASURE_NOT_ADDITIVE: {
    message:
      "This measure can't rank by the selected dimension across another dimension; rank by an additive measure.",
    retryable: false,
  },
  RUNTIME_PIVOT_SORT_REQUIRES_TUPLE: {
    message:
      "This pivot report requires a saved pivot cell for metric sorting. Choose a pivot-cell sort first.",
  },
  RUNTIME_PRESENTATION_NOT_ALLOWED: {
    message:
      "The chart presentation must use dimensions selected by this Insight.",
  },
  SOURCE_VALUE_UNSUPPORTED: {
    message:
      "The source contains a value that cannot be represented in a snapshot.",
  },
  SOURCE_SCHEMA_CHANGED: {
    message: "The source schema changed and the Insight needs review.",
  },
  SOURCE_NOT_REFRESHABLE: {
    message: "This persisted source cannot be refreshed.",
  },
  // Reaches Refresh and report charts alike; the sign-in lives on the source.
  [CONNECTOR_SIGN_IN_EXPIRED]: {
    message: "Google sign-in expired. Sign in again from the data source.",
  },
  TARGET_NOT_READY: {
    message:
      "The requested data isn't ready. Check that its sources and tables exist.",
  },
  FETCH_COMPILE_FAILED: {
    message:
      "This insight couldn't be compiled. Its source table may not have data yet.",
  },
  INSIGHT_NOT_FOUND: {
    message: "This Insight does not exist or has not been published yet.",
  },
};

/** The branded reference failure, also when the materializer wrapped it. */
function invalidReference(
  error: unknown,
): InvalidInsightReferenceError | undefined {
  const cause =
    error instanceof PublishedSourceMaterializationError ? error.cause : error;
  return cause instanceof InvalidInsightReferenceError ? cause : undefined;
}

export function toFetchFailure(
  error: unknown,
  fallback: string,
): InsightFetchResult {
  const sourceCode = error instanceof Error ? error.message : "";
  const named = Object.hasOwn(NAMED_FETCH_FAILURES, sourceCode)
    ? NAMED_FETCH_FAILURES[sourceCode]
    : undefined;
  const code =
    RUNTIME_FAILURE_CODES.has(sourceCode) || named ? sourceCode : fallback;
  const reference = invalidReference(error);
  let result: InsightFetchResult;
  if (reference) {
    result = failed("FETCH_INVALID_REFERENCE", reference.detail());
  } else if (named) {
    result = failed(code, named.message, named.retryable === true);
  } else {
    const message = code.startsWith("RUNTIME_")
      ? "The requested Insight runtime controls are invalid."
      : "Live data could not be fetched.";
    result = failed(code, message, fallback === "FETCH_EXECUTION_FAILED");
  }
  const sourceGenerations = trustedPublishedSourceGenerations(error);
  if (result.status === "failed" && sourceGenerations)
    result.sourceGenerations = sourceGenerations;
  return result;
}

/**
 * Host operation factory; registry.ts binds it to the production executor.
 * Every route is closed: validation, saved-definition, binding, compilation,
 * and connector errors all return a safe failed result rather than an RPC error.
 */
export function createDataFetchFunctions(execute: LiveFetchExecutor) {
  const materialize = async (
    ctx: HostContext,
    insight: EffectiveInsightDefinition,
    target: MaterializationTarget,
  ): Promise<InsightFetchResult> => {
    try {
      return await execute({ context: ctx, insight, target });
    } catch (error) {
      return toFetchFailure(error, "FETCH_EXECUTION_FAILED");
    }
  };
  /**
   * Materializes an unsaved preview. Its frame is ephemeral: a standalone
   * host retires it at the next start, and every host expires it by age (see
   * HostResourceCleanup) unless the caller removes it first. A runInsight
   * result is durable only when it ran the saved definition unchanged.
   *
   * `exclusive: true` gives the caller a frame no other request can receive:
   * the request skips coalescing and the short completed-result replay, so
   * the caller may remove the frame once it has read it.
   */
  const fetchData = hostOperation({
    input: z
      .object({
        insight: z.unknown(),
        presentation: z.unknown().optional(),
        exclusive: z.literal(true).optional(),
        omit: heldColumnsSchema,
      })
      .strict(),
    run: async (ctx, { insight, presentation, exclusive, omit }) => {
      const parsed = definitionSchema.safeParse(insight);
      if (!parsed.success)
        return failed(
          "FETCH_INVALID_DEFINITION",
          "The Insight definition is invalid.",
        );
      const parsedPresentation = insightPresentationSchema
        .optional()
        .safeParse(presentation);
      if (!parsedPresentation.success)
        return failed(
          "FETCH_INVALID_REQUEST",
          "The requested Insight presentation is invalid.",
        );
      try {
        const source = await resolveEphemeralSource(
          ctx,
          parsed.data.baseTableId as UUID,
        );
        const effective: EffectiveInsightDefinition = {
          ...parsed.data,
          source,
          validateReferences: true,
        };
        applyInsightPresentation(effective, parsedPresentation.data);
        const narrowed = omit ? withoutHeldColumns(effective, omit) : effective;
        if (!narrowed) return failed("FETCH_COLUMNS_HELD", NOTHING_LEFT_OUT);
        return materialize(
          ctx,
          narrowed,
          exclusive ? { kind: "ephemeral", exclusive } : { kind: "ephemeral" },
        );
      } catch (error) {
        return toFetchFailure(error, "FETCH_SOURCE_FAILED");
      }
    },
  });
  const refreshDataTable = hostOperation({
    input: z.object({ tableId: z.string().uuid() }).strict(),
    run: async (ctx, { tableId }) => {
      try {
        const source = await resolveEphemeralSource(ctx, tableId as UUID);
        if (source.sourceType !== "dataTable")
          throw new Error("TARGET_NOT_READY");
        return materialize(
          ctx,
          {
            baseTableId: tableId as UUID,
            selectedFields: [],
            metrics: [],
            source,
          },
          { kind: "refresh" },
        );
      } catch (error) {
        return toFetchFailure(error, "FETCH_SOURCE_FAILED");
      }
    },
  });
  const runInsight = hostOperation({
    input: z
      .object({
        insightId: z.string().uuid(),
        runtime: z.unknown().optional(),
        presentation: z.unknown().optional(),
        /**
         * Keep only this many rows, and count the rest. An insight that groups
         * nothing returns its whole table, which can be millions of rows.
         */
        sampleRows: z.number().int().min(1).max(500).optional(),
        omit: heldColumnsSchema,
      })
      .strict(),
    run: async (
      ctx,
      { insightId, runtime, presentation, sampleRows, omit },
    ) => {
      const parsedRuntime = runtimeSchema.optional().safeParse(runtime);
      const parsedPresentation = insightPresentationSchema
        .optional()
        .safeParse(presentation);
      if (!parsedRuntime.success || !parsedPresentation.success)
        return failed(
          "FETCH_INVALID_REQUEST",
          "The requested Insight runtime controls or presentation are invalid.",
        );
      try {
        const saved = await getInsightForFetch(ctx, insightId as UUID);
        const requested = applyInsightRuntime(saved, parsedRuntime.data);
        applyInsightPresentation(requested, parsedPresentation.data);
        const effective = omit
          ? withoutHeldColumns(requested, omit)
          : requested;
        if (!effective) return failed("FETCH_COLUMNS_HELD", NOTHING_LEFT_OUT);
        // Viewer filters, sorts, limits, selections, and chart presentation
        // all change the fingerprint. Only the saved definition itself may
        // become the insight's current result.
        const isSavedDefinition =
          sampleRows === undefined &&
          fingerprintEffectiveInsight(effective) ===
            fingerprintEffectiveInsight(savedInsightDefinition(saved));
        const result = await materialize(
          ctx,
          sampleRows === undefined ? effective : { ...effective, sampleRows },
          isSavedDefinition
            ? { kind: "saved", insightId: insightId as UUID }
            : { kind: "ephemeral" },
        );
        if (result.status !== "failed") return result;
        if (!isSavedDefinition) return result;
        const invocationFingerprints = compatibleInsightFingerprints(effective);
        const prior = await lastSuccessfulForInsight(
          ctx,
          insightId as UUID,
          invocationFingerprints,
        );
        return prior ? { ...result, lastSuccessful: prior } : result;
      } catch (error) {
        // Definition/runtime validation did not produce a valid effective
        // invocation, so no prior frame can be proven equivalent.
        return toFetchFailure(error, "FETCH_SOURCE_FAILED");
      }
    },
  });
  return { fetchData, refreshDataTable, runInsight };
}

/** Resolve caller-supplied base identity against persisted server topology. */
async function resolveEphemeralSource(
  ctx: HostContext,
  sourceId: UUID,
): Promise<InsightSource> {
  const [table, insight] = await Promise.all([
    ctx.metadata.getDataTable(sourceId),
    ctx.metadata.getInsight(sourceId, ctx.principal),
  ]);
  // UUID collisions across namespaces are ambiguous and must not let the
  // caller select which persisted topology wins.
  if (Boolean(table) === Boolean(insight)) throw new Error("TARGET_NOT_READY");
  return table
    ? { sourceType: "dataTable", sourceId }
    : { sourceType: "insight", sourceId };
}

async function getInsightForFetch(
  ctx: HostContext,
  insightId: UUID,
): Promise<Insight> {
  const row = (await ctx.metadata.getInsight(insightId, ctx.principal)) as
    | InsightRow
    | undefined;
  if (!row) throw new Error("INSIGHT_NOT_FOUND");
  return decodeInsight(row);
}

async function lastSuccessfulForInsight(
  ctx: HostContext,
  insightId: UUID,
  invocationFingerprints: readonly string[],
) {
  const rows = (await ctx.metadata.listDataFramesByInsight(
    insightId,
  )) as Array<{
    id: UUID;
    fieldIds: unknown;
    rowCount: number | null;
    analysis: unknown;
    lastRefreshedAt: number | null;
  }>;
  const row =
    rows.find(
      (candidate) =>
        (candidate.analysis as { currentInsightResult?: unknown } | null)
          ?.currentInsightResult === true,
    ) ??
    rows.reduce<(typeof rows)[number] | undefined>(
      (latest, candidate) =>
        !latest ||
        (candidate.lastRefreshedAt ?? 0) > (latest.lastRefreshedAt ?? 0)
          ? candidate
          : latest,
      undefined,
    );
  const stale = row ? staleFrameMetadata(row) : undefined;
  return stale?.definitionFingerprint &&
    invocationFingerprints.includes(stale.definitionFingerprint)
    ? stale
    : undefined;
}
