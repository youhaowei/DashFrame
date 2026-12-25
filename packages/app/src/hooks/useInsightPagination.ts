import { HostOperationError, requestHost } from "@/data/host";
import { queryStatus } from "@/data/query-status";
import { useArtifactList } from "@/data/artifact-lists";
import { queryDataFrame } from "@/lib/data-access/data-frames";
import { buildInsightColumnDisplayNames } from "@/lib/insight-column-display-names";
import { api } from "@dashframe/convex-backend/api";
import {
  buildInsightAvailableFields,
  extractColumnAliasComponents,
} from "@dashframe/engine";
import type {
  ColumnType,
  DataTable,
  Field,
  Insight,
  InsightFetchDefinition,
  InsightRuntimeInput,
  InsightPresentation,
  InsightSourceGeneration,
  UUID,
} from "@dashframe/types";
import type {
  FetchDataParams,
  FetchDataResult,
  VirtualTableColumn,
} from "@dashframe/ui";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  isAutomaticSourcePublication,
  isSelfPublishedSourceRevision,
} from "./source-publication-revision";

/**
 * The host writes its failure text for people; anything else (a dropped
 * connection, a thrown exception) is not fit to show.
 */
function fetchFailureMessage(cause: unknown): string {
  return cause instanceof HostOperationError && cause.serverMessage
    ? cause.message
    : "Live data could not be fetched.";
}

export { isSelfPublishedSourceRevision } from "./source-publication-revision";

const MAX_PAGE_SIZE = 500;
const SUGGESTION_SAMPLE_SIZE = 100;
const EMPTY_DATA_TABLES: readonly DataTable[] = [];
const EMPTY_INSIGHTS: readonly Insight[] = [];
const MAX_COMPOSITION_DEPTH = 16;

export interface UseInsightPaginationOptions {
  insight: Insight | null | undefined;
  /** Unsaved previews are materialized ephemerally; saved insights use runInsight. */
  showModelPreview?: boolean;
  enabled?: boolean;
  runtime?: InsightRuntimeInput;
  presentation?: InsightPresentation;
  /**
   * The caller shows the first rows and the row count, never further pages:
   * the host then keeps a sample instead of copying the whole result.
   */
  sampleOnly?: boolean;
}

/** A sampled frame holds fewer rows than its result; the host counted them. */
function wholeRowCount(
  frame: { rowCount?: number; totalRowCount?: number },
  inFrame: number,
) {
  return frame.totalRowCount ?? inFrame;
}

function toFetchDefinition(insight: Insight): InsightFetchDefinition {
  return {
    baseTableId: insight.source.sourceId,
    selectedFields: insight.selectedFields,
    metrics: insight.metrics,
    filters: insight.filters,
    sorts: insight.sorts,
    joins: insight.joins,
    reporting: insight.reporting,
  };
}

/**
 * Track source-frame generations so mounted consumers update after an
 * external refresh. Automatic Insight materializations also publish new
 * source generations without changing the durable external refresh revision,
 * so all browser contexts can distinguish them without waiting for the host response.
 */
export function buildInsightSourceRevision(
  insight: Insight | null | undefined,
  dataTables: readonly DataTable[],
  insights: readonly Insight[] = EMPTY_INSIGHTS,
): string {
  if (!insight) return "missing-insight";
  const tableById = new Map(dataTables.map((table) => [table.id, table]));
  const insightById = new Map(
    insights
      .filter(
        (candidate) =>
          Array.isArray(candidate.selectedFields) &&
          Array.isArray(candidate.metrics),
      )
      .map((candidate) => [candidate.id, candidate]),
  );
  const parts: string[] = [];

  const visitTable = (tableId: UUID) => {
    const table = tableById.get(tableId);
    const refreshRevision =
      table?.refreshRevision ?? `legacy-${table?.createdAt}`;
    parts.push(
      table
        ? `table:${table.id}:${table.dataFrameId ?? ""}:${table.lastFetchedAt ?? ""}:${refreshRevision}`
        : `missing-table:${tableId}`,
    );
  };
  const visitInsight = (candidate: Insight, ancestry: readonly UUID[]) => {
    if (ancestry.includes(candidate.id)) {
      parts.push(`cycle:${candidate.id}`);
      return;
    }
    if (ancestry.length >= MAX_COMPOSITION_DEPTH) {
      parts.push(`depth:${candidate.id}`);
      return;
    }
    parts.push(
      `insight:${candidate.id}:${JSON.stringify(toFetchDefinition(candidate))}`,
    );
    const source = candidate.source;
    if (source.sourceType === "insight") {
      const upstream = insightById.get(source.sourceId);
      if (upstream) visitInsight(upstream, [...ancestry, candidate.id]);
      else parts.push(`missing-insight:${source.sourceId}`);
    } else visitTable(source.sourceId);
    for (const join of candidate.joins ?? []) visitTable(join.rightTableId);
  };

  const root = insight;
  if (root.source.sourceType === "insight") {
    const upstream = insightById.get(root.source.sourceId);
    if (upstream) visitInsight(upstream, [root.id]);
    else parts.push(`missing-insight:${root.source.sourceId}`);
  } else visitTable(root.source.sourceId);
  for (const join of root.joins ?? []) visitTable(join.rightTableId);
  return parts.join("|");
}

/** Resolve a composed Insight to the DataTable at the root of its source chain. */
export function resolveInsightSourceDataTable(
  insight: Insight | null | undefined,
  dataTables: readonly DataTable[],
  insights: readonly Insight[] = EMPTY_INSIGHTS,
): DataTable | undefined {
  if (!insight) return undefined;
  const tableById = new Map(dataTables.map((table) => [table.id, table]));
  const insightById = new Map(
    insights.map((candidate) => [candidate.id, candidate]),
  );
  const seen = new Set<UUID>();
  let current: Insight | undefined = insight;

  while (
    current &&
    !seen.has(current.id) &&
    seen.size < MAX_COMPOSITION_DEPTH
  ) {
    seen.add(current.id);
    if (current.source.sourceType === "dataTable") {
      return tableById.get(current.source.sourceId);
    }
    current = insightById.get(current.source.sourceId);
  }
  return undefined;
}

type ResultSchemaColumn = Readonly<{
  id: UUID;
  name: string;
  type: string;
}>;

/** Reconnect server result aliases to model fields and repeat-join labels. */
export function resolveInsightResultFields(
  schema: readonly ResultSchemaColumn[],
  insight: Insight | null | undefined,
  dataTables: readonly DataTable[],
  insights: readonly Insight[] = EMPTY_INSIGHTS,
): { fields: Field[]; displayNames: Record<string, string> } {
  if (!insight) {
    return {
      fields: [],
      displayNames: Object.fromEntries(
        schema.map((column) => [column.id, column.name]),
      ),
    };
  }
  const baseTable = resolveInsightSourceDataTable(
    insight,
    dataTables,
    insights,
  );
  const joinedTables = new Map<UUID, DataTable>();
  for (const join of insight.joins ?? []) {
    const table = dataTables.find(
      (candidate) => candidate.id === join.rightTableId,
    );
    if (table) joinedTables.set(table.id, table);
  }
  const availableFields = baseTable
    ? (buildInsightAvailableFields(baseTable, joinedTables, insight) ?? [])
    : [];
  const availableById = new Map(
    availableFields.map((field) => [field.id, field]),
  );
  const parsedColumns = schema.map((column) => ({
    column,
    parsed: column.id.startsWith("field_")
      ? extractColumnAliasComponents(column.id)
      : null,
  }));
  const fields: Field[] = [];
  for (const { column, parsed } of parsedColumns) {
    if (!parsed) continue;
    const fieldId = `${parsed.uuid}${
      parsed.instanceIndex > 0 ? `_j${parsed.instanceIndex}` : ""
    }` as UUID;
    const modelField = availableById.get(fieldId);
    const field: Field = {
      ...(modelField ?? {
        id: fieldId,
        tableId: baseTable?.id ?? insight.source.sourceId,
        name: column.name,
      }),
      columnName: column.id,
      type: column.type as ColumnType,
    };
    fields.push(field);
  }
  const displayNames = {
    ...Object.fromEntries(schema.map((column) => [column.id, column.name])),
    ...buildInsightColumnDisplayNames(
      insight,
      fields,
      baseTable ? { baseTable, joinedTables } : undefined,
    ),
  };
  return { fields, displayNames };
}

/**
 * Materialize an Insight on the server, then page its immutable DataFrame handle.
 * Browser DuckDB is deliberately not part of this path.
 */
export function useInsightPagination({
  insight,
  showModelPreview = false,
  enabled = true,
  runtime,
  presentation,
  sampleOnly = false,
}: UseInsightPaginationOptions) {
  const dataTablesQuery = queryStatus(
    useArtifactList({ query: api.app.listDataTables, args: {} }),
  );
  const dataTables = dataTablesQuery.data ?? EMPTY_DATA_TABLES;
  const insightsQuery = queryStatus(
    useArtifactList({ query: api.app.listInsights, args: {} }),
  );
  const insights = insightsQuery.data ?? EMPTY_INSIGHTS;
  const sourcesReady =
    dataTablesQuery.isLoading !== true && insightsQuery.isLoading !== true;
  const [totalCount, setTotalCount] = useState(0);
  const [columns, setColumns] = useState<VirtualTableColumn[]>([]);
  const [fieldCount, setFieldCount] = useState(0);
  const [isReady, setIsReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dataFrameId, setDataFrameId] = useState<UUID | null>(null);
  const [schema, setSchema] = useState<
    readonly { id: UUID; name: string; type: string }[]
  >([]);
  const [sampleRows, setSampleRows] = useState<Record<string, unknown>[]>([]);
  const [isStale, setIsStale] = useState(false);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [staleReason, setStaleReason] = useState<string | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const activeMaterialization = useRef<{
    requestIdentity: string;
    sourceRevision: string;
    retryGeneration: number;
  } | null>(null);
  const pendingMaterialization = useRef<{
    requestIdentity: string;
    sourceRevision: string;
    retryGeneration: number;
  } | null>(null);
  const completedPublication = useRef<{
    requestIdentity: string;
    sourceRevision: string;
    sourceGenerations: readonly InsightSourceGeneration[];
  } | null>(null);
  const validResult = useRef<{
    requestIdentity: string;
    sourceRevision: string;
  } | null>(null);
  const [sourceRetry, setSourceRetry] = useState(0);
  const activeDataFrameId = useRef<UUID | null>(dataFrameId);
  useLayoutEffect(() => {
    activeDataFrameId.current = dataFrameId;
  }, [dataFrameId]);

  const sampleLimit = sampleOnly ? SUGGESTION_SAMPLE_SIZE : undefined;
  const runtimeKey = JSON.stringify(runtime ?? null);
  const presentationKey = JSON.stringify(presentation ?? null);
  const insightKey = JSON.stringify(
    insight ? toFetchDefinition(insight) : null,
  );
  const sourceRevision = buildInsightSourceRevision(
    insight,
    dataTables,
    insights,
  );
  const requestIdentity = JSON.stringify([
    enabled,
    insight?.id ?? null,
    insightKey,
    runtimeKey,
    presentationKey,
    showModelPreview,
    sampleOnly,
    sourcesReady,
  ]);
  // oxlint-disable-next-line react-hooks-js/exhaustive-deps -- runtimeKey is the stable structural dependency.
  const stableRuntime = useMemo(() => runtime, [runtimeKey]);

  const generationIdentity = JSON.stringify([requestIdentity, sourceRetry]);
  const lastGenerationIdentity = useRef<string | null>(null);
  useLayoutEffect(() => {
    // StrictMode replays effects for the same request. Keep its in-flight
    // response valid; only a changed request or explicit retry supersedes it.
    if (lastGenerationIdentity.current !== generationIdentity) {
      lastGenerationIdentity.current = generationIdentity;
      generation.current += 1;
    }
  }, [generationIdentity]);

  useEffect(() => {
    if (activeMaterialization.current?.requestIdentity === requestIdentity) {
      pendingMaterialization.current = {
        requestIdentity,
        sourceRevision,
        retryGeneration: sourceRetry,
      };
      return;
    }
    const completed = completedPublication.current;
    if (
      completed?.requestIdentity === requestIdentity &&
      isSelfPublishedSourceRevision(
        completed.sourceRevision,
        sourceRevision,
        completed.sourceGenerations,
      )
    ) {
      if (validResult.current?.requestIdentity === requestIdentity)
        validResult.current.sourceRevision = sourceRevision;
      return;
    }
    completedPublication.current = null;
    const valid = validResult.current;
    if (
      valid?.requestIdentity === requestIdentity &&
      isAutomaticSourcePublication(valid.sourceRevision, sourceRevision)
    ) {
      valid.sourceRevision = sourceRevision;
      return;
    }
    const current = generation.current;
    const activeInsight = insight;
    if (!enabled || !activeInsight?.id || !sourcesReady) {
      // This request generation can no longer publish. Forget its in-flight
      // bookkeeping so re-enabling the same structural request starts a fresh
      // materialization instead of waiting on a response this generation will
      // discard before reading its DataFrame.
      activeMaterialization.current = null;
      pendingMaterialization.current = null;
      validResult.current = null;
      queueMicrotask(() => {
        if (current !== generation.current) return;
        setDataFrameId(null);
        setTotalCount(0);
        setColumns([]);
        setSchema([]);
        setSampleRows([]);
        setFieldCount(0);
        setError(null);
        setIsReady(false);
        setIsStale(false);
        setFetchedAt(null);
        setStaleReason(null);
      });
      return;
    }
    const activeRequest = {
      requestIdentity,
      sourceRevision,
      retryGeneration: sourceRetry,
    };
    validResult.current = null;
    activeMaterialization.current = activeRequest;
    pendingMaterialization.current = null;
    queueMicrotask(() => {
      if (current !== generation.current) return;
      setDataFrameId(null);
      setTotalCount(0);
      setColumns([]);
      setSchema([]);
      setSampleRows([]);
      setFieldCount(0);
      setIsReady(false);
      setError(null);
      setIsStale(false);
      setFetchedAt(null);
      setStaleReason(null);
    });
    const materialized = showModelPreview
      ? requestHost(
          "fetchData",
          {
            insight: toFetchDefinition(activeInsight),
            ...(presentation ? { presentation } : {}),
          },
          // Leaving the page or changing the insight must not leave its
          // waiting previews ahead of the next page's.
          () => mounted.current && current === generation.current,
        )
      : requestHost("runInsight", {
          insightId: activeInsight.id,
          ...(stableRuntime ? { runtime: stableRuntime } : {}),
          ...(presentation ? { presentation } : {}),
          sampleRows: sampleLimit,
        });
    let completedOwnFailure = false;
    let completedSourceGenerations:
      | readonly InsightSourceGeneration[]
      | undefined;
    materialized
      .then(
        async (fetchResult) => {
          const publishedSourceGenerations = fetchResult.sourceGenerations;
          if (current !== generation.current) return;
          completedSourceGenerations = publishedSourceGenerations;
          completedOwnFailure =
            fetchResult.status === "failed" && !fetchResult.retryable;
          const retained =
            fetchResult.status === "failed" ? fetchResult.lastSuccessful : null;
          if (fetchResult.status === "failed" && !retained) {
            setDataFrameId(null);
            setTotalCount(0);
            setColumns([]);
            setSchema([]);
            setSampleRows([]);
            setFieldCount(0);
            setError(fetchResult.message);
            setIsReady(false);
            return;
          }
          const resultFrame =
            fetchResult.status === "ready" ? fetchResult : retained!;
          let page;
          try {
            page = await queryDataFrame(resultFrame.dataFrameId, {
              offset: 0,
              limit: SUGGESTION_SAMPLE_SIZE,
            });
          } catch (cause) {
            if (current !== generation.current) return;
            setDataFrameId(null);
            setTotalCount(0);
            setColumns([]);
            setSchema([]);
            setSampleRows([]);
            setFieldCount(0);
            setError(fetchFailureMessage(cause));
            setIsReady(false);
            return;
          }
          if (current !== generation.current) return;
          if (page.status === "failed") {
            setDataFrameId(null);
            setTotalCount(0);
            setColumns([]);
            setSchema([]);
            setSampleRows([]);
            setFieldCount(0);
            setError(page.message);
            setIsReady(false);
            return;
          }
          const nextColumns: VirtualTableColumn[] = page.schema
            .filter((column) => column.id !== "__report_grouping")
            .map(({ id, type }) => ({ name: id, type: type as ColumnType }));
          setDataFrameId(resultFrame.dataFrameId);
          validResult.current = {
            requestIdentity,
            sourceRevision: activeRequest.sourceRevision,
          };
          setTotalCount(wholeRowCount(resultFrame, page.totalCount));
          setColumns(nextColumns);
          setSchema(page.schema);
          setSampleRows(
            page.rows.filter((row) => Number(row.__report_grouping ?? 0) === 0),
          );
          setFieldCount(nextColumns.length);
          setError(null);
          setIsReady(true);
          setIsStale(fetchResult.status === "failed");
          setFetchedAt(resultFrame.fetchedAt);
          setStaleReason(
            fetchResult.status === "failed" ? fetchResult.message : null,
          );
        },
        (cause: unknown) => {
          if (current !== generation.current) return;
          setDataFrameId(null);
          setTotalCount(0);
          setColumns([]);
          setSchema([]);
          setSampleRows([]);
          setFieldCount(0);
          setError(fetchFailureMessage(cause));
          setIsReady(false);
        },
      )
      .finally(() => {
        if (activeMaterialization.current !== activeRequest) return;
        const started = activeRequest;
        const pending = pendingMaterialization.current;
        activeMaterialization.current = null;
        pendingMaterialization.current = null;
        const valid = validResult.current;
        const canSuppressOwnPublication =
          valid?.requestIdentity === started.requestIdentity ||
          completedOwnFailure;
        const ownsPendingSourceRevision = Boolean(
          canSuppressOwnPublication &&
          pending &&
          completedSourceGenerations?.length &&
          isSelfPublishedSourceRevision(
            started.sourceRevision,
            pending.sourceRevision,
            completedSourceGenerations,
          ),
        );
        const recognizesPendingSourceRevision = Boolean(
          pending &&
          valid?.requestIdentity === started.requestIdentity &&
          isAutomaticSourcePublication(
            valid.sourceRevision,
            pending.sourceRevision,
          ),
        );
        const pendingRequiresRetry = Boolean(
          pending &&
          (pending.retryGeneration !== started.retryGeneration ||
            pending.requestIdentity !== started.requestIdentity ||
            (pending.sourceRevision !== started.sourceRevision &&
              !ownsPendingSourceRevision &&
              !recognizesPendingSourceRevision)),
        );
        if (
          canSuppressOwnPublication &&
          completedSourceGenerations?.length &&
          !pendingRequiresRetry
        )
          completedPublication.current = {
            requestIdentity: started.requestIdentity,
            sourceRevision: started.sourceRevision,
            sourceGenerations: completedSourceGenerations,
          };
        if (
          pending?.requestIdentity === started.requestIdentity &&
          (ownsPendingSourceRevision || recognizesPendingSourceRevision) &&
          valid?.requestIdentity === started.requestIdentity
        )
          valid.sourceRevision = pending.sourceRevision;
        if (pendingRequiresRetry) {
          completedPublication.current = null;
          validResult.current = null;
          setSourceRetry((value) => value + 1);
        }
      });
    // oxlint-disable-next-line react-hooks-js/exhaustive-deps -- structural keys intentionally gate rematerialization.
  }, [
    enabled,
    insight?.id,
    insightKey,
    runtimeKey,
    presentationKey,
    requestIdentity,
    showModelPreview,
    sampleLimit,
    sourceRevision,
    sourceRetry,
    sourcesReady,
    // stableRuntime is represented by runtimeKey above.
  ]);

  const fetchData = useCallback(
    async (params: FetchDataParams): Promise<FetchDataResult> => {
      if (!dataFrameId) return { rows: [], totalCount: 0 };
      const current = generation.current;
      const requestedDataFrameId = dataFrameId;
      const remaining = Math.max(0, totalCount - params.offset);
      if (remaining === 0) return { rows: [], totalCount };
      let page;
      try {
        page = await queryDataFrame(dataFrameId, {
          offset: params.offset,
          limit: Math.min(params.limit, remaining, MAX_PAGE_SIZE),
          sort:
            params.sortColumn && params.sortDirection
              ? [
                  {
                    fieldId: params.sortColumn as UUID,
                    direction: params.sortDirection,
                  },
                ]
              : undefined,
        });
      } catch {
        return { rows: [], totalCount: 0 };
      }
      if (
        current !== generation.current ||
        activeDataFrameId.current !== requestedDataFrameId
      ) {
        return { rows: [], totalCount: 0 };
      }
      return page.status === "ready"
        ? { rows: page.rows, totalCount }
        : { rows: [], totalCount: 0 };
    },
    [dataFrameId, totalCount],
  );

  const { fields: resolvedFields, displayNames: columnDisplayNames } = useMemo(
    () => resolveInsightResultFields(schema, insight, dataTables, insights),
    [dataTables, insight, insights, schema],
  );

  const retry = () => {
    // Explicit retries supersede a completed materialization's publication
    // proof. Subscription updates should still use that proof automatically.
    completedPublication.current = null;
    setSourceRetry((value) => value + 1);
  };

  return {
    dataFrameId,
    fetchData,
    totalCount,
    columns,
    fieldCount,
    isReady,
    error,
    schema,
    sampleRows,
    isStale,
    fetchedAt,
    staleReason,
    columnDisplayNames,
    columnTypeMap: Object.fromEntries(
      schema.map((column) => [column.id, column.type as ColumnType]),
    ),
    resolvedFields,
    retry,
  };
}
