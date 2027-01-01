import type { Insight, InsightFetchResult } from "@dashframe/types";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  applyInsightRuntime,
  createDataFetchFunctions,
  fingerprintEffectiveInsight,
  toFetchFailure,
} from "./data-fetch";
import type { HostContext } from "./context";
import { PublishedSourceMaterializationError } from "./data-fetch/published-source-error";
import {
  assertInsightReferences,
  InvalidInsightReferenceError,
} from "./data-fetch/references";
import { productionMaterializerDependencies } from "./data-fetch/production";
import { fieldIdToColumnAlias, MissingColumnError } from "@dashframe/engine";

const insight: Insight = {
  id: "insight-1",
  name: "Revenue",
  source: { sourceType: "dataTable", sourceId: "table-1" },
  selectedFields: ["region", "date"],
  metrics: [],
  createdAt: 0,
  filters: [
    { id: "region-filter", field: "region", operator: "eq", value: "US" },
    { id: "date-filter", field: "date", operator: "gte", value: "2026-01-01" },
  ],
  runtimeControls: {
    filters: [
      {
        key: "region",
        filterId: "region-filter",
        label: "Region",
        required: true,
      },
      { key: "from", filterId: "date-filter", label: "From", allowClear: true },
    ],
    sort: { allowedFieldIds: ["date"], maxKeys: 1 },
    limit: { min: 1, max: 100 },
  },
};

function fetchContext(): HostContext {
  return {
    principal: { kind: "user", userId: "user" },
    metadata: {
      getDataTable: async (id: string) => ({ id }),
      getInsight: async () => undefined,
    },
  } as unknown as HostContext;
}

const productFieldId = "10000000-0000-4000-8000-000000000001";
const countryFieldId = "10000000-0000-4000-8000-000000000002";

const previewDefinition = {
  baseTableId: "table-1",
  selectedFields: [productFieldId],
  metrics: [],
};

describe("Insight presentation requests", () => {
  it("uses an ephemeral frame after runtime selection and never offers a saved fallback", async () => {
    const insightId = "00000000-0000-4000-8000-000000000001";
    const listDataFramesByInsight = vi.fn(async () => []);
    const context = {
      principal: { kind: "user", userId: "user" },
      metadata: {
        getInsight: async () => ({
          id: insightId,
          name: "Saved",
          createdAt: 0,
          definition: {
            source: { sourceType: "dataTable", sourceId: "table-1" },
            selectedFields: [productFieldId, countryFieldId],
            metrics: [],
            runtimeControls: {
              dimensions: {
                allowedIds: [productFieldId, countryFieldId],
                maxSelected: 1,
              },
            },
          },
        }),
        listDataFramesByInsight,
      },
    } as unknown as HostContext;
    const execute = vi.fn(async (): Promise<InsightFetchResult> => ({
      status: "failed",
      code: "FETCH_EXECUTION_FAILED",
      message: "failed",
      retryable: false,
      diagnosticId: "diagnostic",
    }));
    const { runInsight } = createDataFetchFunctions(execute);

    const result = await runInsight(context, {
      insightId,
      runtime: { dimensions: [countryFieldId] },
      presentation: { dimensions: [countryFieldId] },
    });

    expect(result.status).toBe("failed");
    expect(execute).toHaveBeenCalledWith({
      context,
      insight: expect.objectContaining({
        selectedFields: [countryFieldId],
        presentation: { dimensions: [countryFieldId] },
      }),
      target: { kind: "ephemeral" },
    });
    expect(listDataFramesByInsight).not.toHaveBeenCalled();

    execute.mockClear();
    execute.mockResolvedValueOnce({
      status: "ready",
      dataFrameId: "canonical-frame",
      schema: [],
      rowCount: 0,
      definitionFingerprint: "canonical-fingerprint",
      provenance: { connectorKind: "notion", bindingVersion: "v1" },
      fetchedAt: 123,
    });
    await runInsight(context, {
      insightId,
      runtime: { dimensions: [countryFieldId] },
    });
    expect(execute).toHaveBeenCalledWith({
      context,
      insight: expect.not.objectContaining({ presentation: expect.anything() }),
      target: { kind: "ephemeral" },
    });
  });
});

describe("applyInsightRuntime", () => {
  it("lets a viewer hide every field only when a metric remains to show", () => {
    const open: Insight = {
      ...insight,
      runtimeControls: {
        dimensions: { allowedIds: ["region", "date"], maxSelected: 2 },
      },
    };
    expect(() => applyInsightRuntime(open, { dimensions: [] })).toThrow(
      "RUNTIME_SELECTION_EMPTY",
    );
    const withMetric: Insight = {
      ...open,
      metrics: [
        {
          id: "orders",
          name: "Orders",
          sourceTable: "table-1",
          aggregation: "count",
        },
      ],
    };
    expect(
      applyInsightRuntime(withMetric, { dimensions: [] }).selectedFields,
    ).toEqual([]);
  });

  it("switches declared dimensions and measures without dropping calculation dependencies or mutating the report", () => {
    const saved: Insight = {
      ...insight,
      metrics: [
        {
          id: "orders",
          name: "Orders",
          sourceTable: "table-1",
          aggregation: "count",
        },
        {
          id: "rate",
          name: "Rate",
          sourceTable: "table-1",
          aggregation: "count",
          expression: {
            kind: "binary",
            operator: "divide",
            left: { kind: "measure", measureId: "orders" },
            right: { kind: "constant", value: 10 },
          },
        },
      ],
      runtimeControls: {
        dimensions: { allowedIds: ["region", "date"], maxSelected: 1 },
        measures: { allowedIds: ["orders", "rate"], maxSelected: 1 },
      },
    };
    const original = JSON.stringify(saved);
    const result = applyInsightRuntime(saved, {
      dimensions: ["region"],
      measures: ["rate"],
    });
    expect(result.selectedFields).toEqual(["region"]);
    expect(result.runtimeDimensionsChanged).toBe(true);
    expect(result.reporting?.measureIds).toEqual(["rate"]);
    expect(result.metrics).toHaveLength(2);
    expect(JSON.stringify(saved)).toBe(original);
    for (const runtime of [
      { dimensions: ["unknown"] },
      { dimensions: ["region", "date"] },
      { measures: [] },
      { measures: ["orders", "orders"] },
      { measures: ["unknown"] },
    ])
      expect(() => applyInsightRuntime(saved, runtime)).toThrow(
        "RUNTIME_SELECTION_NOT_ALLOWED",
      );
    expect(() =>
      applyInsightRuntime(insight, { dimensions: ["region"] }),
    ).toThrow("RUNTIME_SELECTION_NOT_ALLOWED");
  });

  it("keeps the saved fields and measures that are not viewer choices", () => {
    const saved: Insight = {
      ...insight,
      selectedFields: ["region", "date"],
      metrics: [
        {
          id: "orders",
          name: "Orders",
          sourceTable: "table-1",
          aggregation: "count",
        },
        {
          id: "rate",
          name: "Rate",
          sourceTable: "table-1",
          aggregation: "count",
        },
      ],
      runtimeControls: {
        // Only date and product are viewer choices; region always shows.
        dimensions: { allowedIds: ["date", "product"], maxSelected: 2 },
        measures: { allowedIds: ["rate"], maxSelected: 1 },
      },
    };
    const result = applyInsightRuntime(saved, {
      dimensions: ["region", "product"],
      measures: ["orders"],
    });
    expect(result.selectedFields).toEqual(["region", "product"]);
    expect(result.reporting?.measureIds).toEqual(["orders"]);
    // The cap counts only the viewer's picks, never the fixed fields.
    expect(
      applyInsightRuntime(saved, {
        dimensions: ["region", "date", "product"],
      }).selectedFields,
    ).toEqual(["region", "date", "product"]);
    const oneChoice: Insight = {
      ...saved,
      runtimeControls: {
        dimensions: { allowedIds: ["date", "product"], maxSelected: 1 },
      },
    };
    expect(() =>
      applyInsightRuntime(oneChoice, {
        dimensions: ["region", "date", "product"],
      }),
    ).toThrow("RUNTIME_SELECTION_NOT_ALLOWED");
    for (const runtime of [
      // Dropping a fixed field or measure is refused.
      { dimensions: ["date"] },
      { measures: ["rate"] },
      // A field outside the saved selection must be a viewer choice.
      { dimensions: ["region", "country"] },
    ])
      expect(() => applyInsightRuntime(saved, runtime)).toThrow(
        "RUNTIME_SELECTION_NOT_ALLOWED",
      );
  });

  it("uses only declared keys while retaining saved field and operator", () => {
    expect(
      applyInsightRuntime(insight, { filters: { region: "CA" } }).filters,
    ).toEqual([
      { id: "region-filter", field: "region", operator: "eq", value: "CA" },
      {
        id: "date-filter",
        field: "date",
        operator: "gte",
        value: "2026-01-01",
      },
    ]);
  });

  it("rejects unknown keys and missing required values", () => {
    expect(() =>
      applyInsightRuntime(insight, { filters: { sql: "select" } }),
    ).toThrow("RUNTIME_FILTER_NOT_DECLARED");
    expect(() => applyInsightRuntime(insight, { filters: {} })).toThrow(
      "RUNTIME_FILTER_REQUIRED",
    );
    expect(() => applyInsightRuntime(insight, undefined)).toThrow(
      "RUNTIME_FILTER_REQUIRED",
    );
  });

  it("defaults clear to forbidden and respects explicit clear declarations", () => {
    expect(() =>
      applyInsightRuntime(insight, { filters: { region: null } }),
    ).toThrow("RUNTIME_FILTER_REQUIRED");
    expect(
      applyInsightRuntime(insight, { filters: { region: "US", from: null } })
        .filters,
    ).toEqual([
      { id: "region-filter", field: "region", operator: "eq", value: "US" },
    ]);

    const optionalWithoutClearPermission: Insight = {
      ...insight,
      runtimeControls: {
        filters: [
          { key: "region", filterId: "region-filter", label: "Region" },
        ],
      },
    };
    expect(() =>
      applyInsightRuntime(optionalWithoutClearPermission, {
        filters: { region: null },
      }),
    ).toThrow("RUNTIME_FILTER_CLEAR_NOT_ALLOWED");
  });

  it("preserves the saved pivot tuple when runtime changes its metric sort direction", () => {
    const pivotValues = [{ fieldId: "region", value: "US" }];
    const saved: Insight = {
      ...insight,
      metrics: [
        {
          id: "revenue-total",
          name: "Revenue",
          sourceTable: "table-1",
          columnName: "revenue",
          aggregation: "sum",
        },
      ],
      reporting: { pivotFields: ["region"] },
      sorts: [
        {
          field: "metric_revenue_total",
          direction: "desc",
          pivotValues,
        },
      ],
      runtimeControls: {
        sort: { allowedFieldIds: ["revenue-total"], maxKeys: 1 },
      },
    };

    expect(
      applyInsightRuntime(saved, {
        sort: [{ fieldId: "revenue-total", direction: "asc" }],
      }).sorts,
    ).toEqual([
      {
        field: "metric_revenue_total",
        direction: "asc",
        pivotValues,
      },
    ]);
  });

  it("converts internal failures to safe, row-free failed results", () => {
    expect(
      toFetchFailure(
        new Error("connector password leaked"),
        "FETCH_EXECUTION_FAILED",
      ),
    ).toMatchObject({
      status: "failed",
      code: "FETCH_EXECUTION_FAILED",
      message: "Live data could not be fetched.",
      retryable: true,
    });
    expect(
      toFetchFailure(
        new Error("RUNTIME_PIVOT_SORT_REQUIRES_TUPLE"),
        "FETCH_EXECUTION_FAILED",
      ),
    ).toMatchObject({
      code: "RUNTIME_PIVOT_SORT_REQUIRES_TUPLE",
      message:
        "This pivot report requires a saved pivot cell for metric sorting. Choose a pivot-cell sort first.",
    });
    expect(
      toFetchFailure(new Error("__proto__"), "FETCH_EXECUTION_FAILED"),
    ).toMatchObject({
      status: "failed",
      code: "FETCH_EXECUTION_FAILED",
      message: "Live data could not be fetched.",
      retryable: true,
    });
    expect(
      toFetchFailure(
        new Error("RUNTIME_connector token=secret"),
        "FETCH_EXECUTION_FAILED",
      ),
    ).toMatchObject({
      status: "failed",
      code: "FETCH_EXECUTION_FAILED",
      message: "Live data could not be fetched.",
    });
    expect(
      toFetchFailure(
        new Error("RUNTIME_LIMIT_OUT_OF_RANGE"),
        "FETCH_SOURCE_FAILED",
      ),
    ).toMatchObject({
      status: "failed",
      code: "RUNTIME_LIMIT_OUT_OF_RANGE",
      retryable: false,
    });
    // Only the host-built reference error carries its message, also when the
    // materializer wrapped it; a provider error naming the code cannot.
    expect(
      toFetchFailure(
        new PublishedSourceMaterializationError(
          new InvalidInsightReferenceError('Unknown sort fields: "x".'),
          [],
        ),
        "FETCH_EXECUTION_FAILED",
      ),
    ).toMatchObject({
      code: "FETCH_INVALID_REFERENCE",
      message: 'Unknown sort fields: "x".',
      retryable: false,
    });
    expect(
      toFetchFailure(
        new Error("FETCH_INVALID_REFERENCE"),
        "FETCH_EXECUTION_FAILED",
      ),
    ).toMatchObject({
      code: "FETCH_EXECUTION_FAILED",
      message: "Live data could not be fetched.",
    });
    expect(
      toFetchFailure(
        new Error("RUNTIME_TOPN_MEASURE_NOT_ADDITIVE"),
        "FETCH_EXECUTION_FAILED",
      ),
    ).toMatchObject({
      code: "RUNTIME_TOPN_MEASURE_NOT_ADDITIVE",
      message:
        "This measure can't rank by the selected dimension across another dimension; rank by an additive measure.",
      retryable: false,
    });
  });

  it("accepts publication pointers only from the branded materializer failure", () => {
    const tableId = "10000000-0000-4000-8000-000000000001";
    const dataFrameId = "10000000-0000-4000-8000-000000000002";
    const spoofed = new Error("provider failure") as Error & {
      sourceGenerations: unknown[];
    };
    spoofed.sourceGenerations = [
      { tableId: "secret-table", dataFrameId: "secret-frame", leak: "secret" },
    ];
    expect(
      toFetchFailure(spoofed, "FETCH_EXECUTION_FAILED"),
    ).not.toHaveProperty("sourceGenerations");

    const trusted = new PublishedSourceMaterializationError(
      new Error("FETCH_COMPILE_FAILED"),
      [
        { tableId, dataFrameId, lastFetchedAt: 123, extra: "discarded" },
        { tableId: "", dataFrameId: "invalid" },
        { tableId, dataFrameId },
        { tableId, dataFrameId, lastFetchedAt: Infinity },
      ],
    );
    expect(toFetchFailure(trusted, "FETCH_EXECUTION_FAILED")).toMatchObject({
      status: "failed",
      code: "FETCH_COMPILE_FAILED",
      message:
        "This insight couldn't be compiled. Its source table may not have data yet.",
      retryable: false,
      sourceGenerations: [{ tableId, dataFrameId, lastFetchedAt: 123 }],
    });
  });
});

describe("runInsight", () => {
  it("reports a missing or unpublished Insight as not found", async () => {
    const execute = vi.fn();
    const { runInsight } = createDataFetchFunctions(execute);
    const result = await runInsight(fetchContext(), {
      insightId: crypto.randomUUID(),
    });
    expect(result).toMatchObject({
      status: "failed",
      code: "INSIGHT_NOT_FOUND",
      retryable: false,
    });
    expect((result as { message: string }).message).toMatch(
      /not been published/i,
    );
    expect((result as { message: string }).message).not.toContain("fetch_data");
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    ["no runtime", "saved", undefined],
    ["an empty runtime", "saved", { filters: {} }],
    ["a filter at its saved value", "saved", { filters: { region: "US" } }],
    ["a changed filter", "ephemeral", { filters: { region: "CA" } }],
    ["a cleared filter", "ephemeral", { filters: { region: null } }],
    [
      "a sort",
      "ephemeral",
      { sort: [{ fieldId: countryFieldId, direction: "asc" }] },
    ],
    ["a limit", "ephemeral", { limit: 5 }],
  ])("publishes a run with %s as %s", async (_case, kind, runtime) => {
    const insightId = crypto.randomUUID();
    const execute = vi.fn(
      async (_args: { target: unknown }): Promise<InsightFetchResult> => ({
        status: "ready",
        dataFrameId: "frame",
        schema: [],
        rowCount: 0,
        definitionFingerprint: "fingerprint",
        provenance: { connectorKind: "notion", bindingVersion: "v1" },
        fetchedAt: 123,
      }),
    );
    const context = fetchContext();
    context.metadata.getInsight = async () =>
      ({
        id: insightId,
        name: "Saved",
        createdAt: 0,
        definition: {
          source: { sourceType: "dataTable", sourceId: "table-1" },
          selectedFields: [countryFieldId],
          metrics: [],
          filters: [
            {
              id: "region-filter",
              field: countryFieldId,
              operator: "eq",
              value: "US",
            },
          ],
          runtimeControls: {
            filters: [
              {
                key: "region",
                filterId: "region-filter",
                label: "Region",
                allowClear: true,
              },
            ],
            sort: { allowedFieldIds: [countryFieldId], maxKeys: 1 },
            limit: { min: 1, max: 100 },
          },
        },
      }) as never;
    const { runInsight } = createDataFetchFunctions(execute);
    expect(await runInsight(context, { insightId, runtime })).toMatchObject({
      status: "ready",
    });
    expect(execute.mock.calls.map(([args]) => args.target)).toEqual([
      kind === "saved" ? { kind, insightId } : { kind },
    ]);
  });

  it("names a lost column and offers no earlier rows in its place", async () => {
    const insightId = crypto.randomUUID();
    let fingerprint = "";
    const context = fetchContext();
    context.metadata.getInsight = async () =>
      ({
        id: insightId,
        name: "Saved",
        createdAt: 0,
        definition: {
          source: { sourceType: "dataTable", sourceId: "table-1" },
          selectedFields: [countryFieldId],
          metrics: [],
          filters: [{ field: "Channel", operator: "eq", value: "Online" }],
        },
      }) as never;
    context.metadata.listDataFramesByInsight = async () =>
      [
        {
          id: "earlier",
          fieldIds: [],
          rowCount: 1,
          lastRefreshedAt: 1,
          analysis: {
            schema: [],
            definitionFingerprint: fingerprint,
            provenance: { connectorKind: "local", bindingVersion: "v1" },
            fetchedAt: 1,
          },
        },
      ] as never;
    const failWith = (error: Error) =>
      createDataFetchFunctions(async ({ insight: effective }) => {
        fingerprint = fingerprintEffectiveInsight(effective);
        throw error;
      }).runInsight(context, { insightId });

    expect(await failWith(new Error("connection lost"))).toHaveProperty(
      "lastSuccessful",
    );
    const wrapped = (error: Error) =>
      new PublishedSourceMaterializationError(error, []);
    // As thrown by an insight two levels below this one.
    const result = await failWith(
      wrapped(
        wrapped(
          new MissingColumnError("filter", [
            "field_type",
            countryFieldId,
            fieldIdToColumnAlias(countryFieldId),
          ]),
        ),
      ),
    );
    expect(result).toMatchObject({
      status: "failed",
      code: "FETCH_COLUMN_MISSING",
      message:
        'A filter uses "field_type", which the data no longer has. Change or remove the filter to see numbers again.',
      retryable: false,
    });
    expect(result).not.toHaveProperty("lastSuccessful");
  });
});

describe("fetchData exclusive", () => {
  it("asks for an exclusive ephemeral frame only when the caller does", async () => {
    const execute = vi.fn(
      async (_args: { target: unknown }): Promise<InsightFetchResult> => ({
        status: "failed",
        code: "EXPECTED",
        message: "expected",
        retryable: false,
        diagnosticId: "diagnostic",
      }),
    );
    const { fetchData } = createDataFetchFunctions(execute);
    await fetchData(fetchContext(), {
      insight: previewDefinition,
      exclusive: true,
    });
    await fetchData(fetchContext(), { insight: previewDefinition });
    expect(execute.mock.calls.map(([args]) => args.target)).toEqual([
      { kind: "ephemeral", exclusive: true },
      { kind: "ephemeral" },
    ]);
  });
});

describe("fetchData measure contracts", () => {
  const tableId = "50000000-0000-4000-8000-000000000000";
  const week = "50000000-0000-4000-8000-000000000001";
  const channel = "50000000-0000-4000-8000-000000000002";
  const sessions = "50000000-0000-4000-8000-000000000003";
  const table = {
    id: tableId,
    name: "ga4",
    dataFrameId: "50000000-0000-4000-8000-0000000000ff",
    fields: [
      {
        id: week,
        name: "Week",
        columnName: "week",
        type: "date",
        scope: "time",
      },
      {
        id: channel,
        name: "Channel",
        columnName: "channel",
        type: "string",
        scope: "session",
      },
      {
        id: sessions,
        name: "Sessions",
        columnName: "sessions",
        type: "number",
      },
    ].map((field) => ({ ...field, tableId })),
    metrics: [],
    createdAt: 0,
  };
  const metric = (contract?: unknown) => ({
    id: "50000000-0000-4000-8000-0000000000aa",
    name: "Total Sessions",
    sourceTable: tableId,
    columnName: "sessions",
    aggregation: "sum",
    ...(contract ? { contract } : {}),
  });

  /** Compiles what the host would run, with the production compiler. */
  async function compiledSql(contract?: unknown) {
    let sql: string | undefined;
    const { fetchData } = createDataFetchFunctions(async ({ insight }) => {
      sql = productionMaterializerDependencies().compile({
        insight,
        tables: new Map([[tableId, table as never]]),
      } as never);
      return {
        status: "failed",
        code: "EXPECTED",
        message: "compiled",
        retryable: false,
        diagnosticId: "d",
      };
    });
    const result = await fetchData(fetchContext(), {
      insight: {
        baseTableId: tableId,
        selectedFields: [week],
        metrics: [metric(contract)],
      },
      presentation: { dimensions: [week] },
      exclusive: true,
    });
    return { sql, result };
  }

  it("honours a scope-restricted additive measure in a preview", async () => {
    // Summed over time only: grouping by week drops the session-scoped
    // channel, which must block the total rather than sum across it.
    const { sql } = await compiledSql({
      kind: "additive",
      additiveOver: ["time"],
    });
    expect(sql).toContain(
      `COUNT(DISTINCT ROW("${fieldIdToColumnAlias(channel)}")) <= 1`,
    );
    const plain = await compiledSql();
    expect(plain.sql).not.toContain("COUNT(DISTINCT ROW");
  });

  it("rejects a malformed or invalid contract", async () => {
    for (const contract of [
      { kind: "ratio" },
      { kind: "additive", additiveOver: ["galaxy"] },
    ]) {
      const { sql, result } = await compiledSql(contract);
      expect(sql).toBeUndefined();
      expect(result).toMatchObject({ code: "FETCH_INVALID_DEFINITION" });
    }
  });
});

describe("fetchData references", () => {
  const tableId = "60000000-0000-4000-8000-000000000000";
  const project = "60000000-0000-4000-8000-000000000001";
  const amount = "60000000-0000-4000-8000-000000000002";
  const table = {
    id: tableId,
    name: "projects",
    dataFrameId: "60000000-0000-4000-8000-0000000000ff",
    fields: [
      {
        id: project,
        name: "Project",
        columnName: "project_id",
        type: "string",
      },
      { id: amount, name: "Amount", columnName: "amount", type: "number" },
    ].map((field) => ({ ...field, tableId })),
    metrics: [],
    createdAt: 0,
  };
  const total = {
    id: "m1",
    name: "Total",
    sourceTable: tableId,
    columnName: "amount",
    aggregation: "sum" as const,
  };

  /** Runs host fetchData with the production compiler as the executor. */
  async function fetchCompiled(insight: Record<string, unknown>) {
    let sql: string | undefined;
    const compile = (definition: unknown) =>
      productionMaterializerDependencies().compile({
        insight: definition,
        tables: new Map([[tableId, table as never]]),
      } as never);
    const { fetchData } = createDataFetchFunctions(async ({ insight }) => {
      sql = compile(insight);
      return {
        status: "failed",
        code: "EXPECTED",
        message: "compiled",
        retryable: false,
        diagnosticId: "d",
      };
    });
    const result = await fetchData(fetchContext(), {
      insight: { baseTableId: tableId, metrics: [total], ...insight },
    });
    return { sql, result, compile };
  }

  it("names unknown selectedFields and sorts instead of dropping them", async () => {
    const field = await fetchCompiled({ selectedFields: ["project_id"] });
    expect(field.sql).toBeUndefined();
    expect(field.result).toMatchObject({
      status: "failed",
      code: "FETCH_INVALID_REFERENCE",
      retryable: false,
    });
    const fieldMessage = (field.result as { message: string }).message;
    expect(fieldMessage).toContain(`"project_id" (use field id "${project}")`);
    expect(fieldMessage).toContain(`${amount} ("amount")`);

    const sorts = await fetchCompiled({
      selectedFields: [project],
      sorts: [
        { field: "m1", direction: "desc" },
        { field: "nonexistent_field", direction: "asc" },
        { field: "amount", direction: "asc" },
        {
          field: fieldIdToColumnAlias(project),
          direction: "desc",
          pivotValues: [{ fieldId: project, value: "alpha" }],
        },
      ],
    });
    expect(sorts.result).toMatchObject({ code: "FETCH_INVALID_REFERENCE" });
    const sortMessage = (sorts.result as { message: string }).message;
    expect(sortMessage).toContain(`"m1" (metric sorts use "metric_m1")`);
    expect(sortMessage).toContain(`"nonexistent_field", "amount" (that field`);
    expect(sortMessage).toContain(
      `"${fieldIdToColumnAlias(project)}" (pivot sorts require a metric column`,
    );
    expect(sortMessage).toContain(
      `${fieldIdToColumnAlias(project)} ("project_id"), metric_m1 ("Total")`,
    );

    const filters = await fetchCompiled({
      selectedFields: [project],
      filters: [
        { field: "created_at", operator: "gte", value: 1 },
        { field: "m1", operator: "gt", value: 1 },
        { field: "amount", operator: "gt", value: 1 },
      ],
    });
    expect(filters.sql).toBeUndefined();
    expect(filters.result).toMatchObject({ code: "FETCH_INVALID_REFERENCE" });
    expect((filters.result as { message: string }).message).toContain(
      `Unknown filter fields: "created_at", "m1" (metric filters use "metric_m1"). `,
    );

    const bounded = await fetchCompiled({
      selectedFields: Array.from({ length: 45 }, (_, i) => `bad_${i}`),
      metrics: [{ ...total, name: "M".repeat(500) }],
      sorts: [{ field: "missing", direction: "asc" }],
    });
    expect(bounded.result).toMatchObject({ code: "FETCH_INVALID_REFERENCE" });
    const boundedMessage = (bounded.result as { message: string }).message;
    expect(boundedMessage).toContain("and 5 more");
    expect(boundedMessage).not.toContain("M".repeat(120));

    // A bare column name shared across joined tables is rejected as ambiguous.
    expect(() =>
      assertInsightReferences(
        {
          baseTableId: tableId,
          selectedFields: [],
          metrics: [total],
          filters: [{ field: "project_id", operator: "eq", value: "a" }],
        } as never,
        [table.fields[0], { ...table.fields[0], id: amount }] as never,
      ),
    ).toThrow(InvalidInsightReferenceError);
    const joinedProject = "60000000-0000-4000-8000-000000000003";
    expect(() =>
      assertInsightReferences(
        {
          baseTableId: tableId,
          selectedFields: [joinedProject],
          metrics: [total],
          sorts: [{ field: "project_id", direction: "asc" }],
        } as never,
        [
          ...table.fields,
          {
            id: joinedProject,
            tableId: "60000000-0000-4000-8000-000000000099",
            name: "Project",
            columnName: "project_id",
            type: "string",
          },
        ] as never,
      ),
    ).toThrow(InvalidInsightReferenceError);

    // A saved Insight's compile (runInsight) keeps the engine's tolerance.
    expect(
      sorts.compile({
        baseTableId: tableId,
        selectedFields: ["project_id", project],
        metrics: [total],
        sorts: [{ field: "nonexistent_field", direction: "asc" }],
      }),
    ).toContain("SELECT");
  });

  it("lets a filter name its column by field id", async () => {
    const { sql } = await fetchCompiled({
      selectedFields: [project],
      filters: [{ field: project, operator: "eq", value: "alpha" }],
    });
    expect(sql).toContain(`WHERE "${fieldIdToColumnAlias(project)}" = 'alpha'`);
  });
});
