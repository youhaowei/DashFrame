import {
  nativeQueryMocks,
  nativeMutationMock,
  hostQueryMock,
  hostMutationMock,
} from "@/test/native-query-fixture";
/** VisualizationDisplay saved execution and declared runtime-control coverage. */
import type { Insight, Visualization } from "@dashframe/types";
import { parseEncoding } from "@dashframe/types";
import {
  fieldIdToColumnAlias,
  getMetricDisplayLabel,
  metricIdToColumnAlias,
  resolveEncodingToResultFrame,
} from "@dashframe/engine";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { resolveDashboardRuntime } from "@/lib/insights/dashboard-runtime";
import { VisualizationDisplay } from "./VisualizationDisplay";

// ── Mocks ────────────────────────────────────────────────────────────────────

const { mockUseInsightPagination } = vi.hoisted(() => ({
  mockUseInsightPagination: vi.fn(),
}));

vi.mock("@/hooks/useInsightPagination", () => ({
  resolveInsightSourceDataTable: (
    _insight: unknown,
    dataTables: readonly unknown[],
  ) => dataTables[0],
  useInsightPagination: (opts: unknown) => mockUseInsightPagination(opts),
}));

const { mockUseInsightView } = vi.hoisted(() => ({
  mockUseInsightView: vi.fn(),
}));

vi.mock("@/hooks/useInsightView", () => ({
  useInsightView: (insight: unknown, options: unknown) =>
    mockUseInsightView(insight, options),
}));

const { mockUseChartEngine } = vi.hoisted(() => ({
  mockUseChartEngine: vi.fn(),
}));

vi.mock("@/components/providers/ChartEngineProvider", () => ({
  useChartEngine: () => mockUseChartEngine(),
}));

const { mockUseVisualizations, mockUseInsights, mockUseDataTables } =
  vi.hoisted(() => ({
    mockUseVisualizations: vi.fn(),
    mockUseInsights: vi.fn(),
    mockUseDataTables: vi.fn(),
  }));

vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  ...nativeQueryMocks((ref: { _path: string }) => {
    if (ref._path === "listVisualizations") return mockUseVisualizations();
    if (ref._path === "listInsights") return mockUseInsights();
    if (ref._path === "listDataTables") return mockUseDataTables();
    throw new Error(`Unexpected query: ${ref._path}`);
  }),
  useMutation: nativeMutationMock(() => ({ mutateAsync: vi.fn() })),
}));
vi.mock("@/data/host", () => ({
  useHostQuery: hostQueryMock((ref: { _path: string }) => {
    if (ref._path === "listVisualizations") return mockUseVisualizations();
    if (ref._path === "listInsights") return mockUseInsights();
    if (ref._path === "listDataTables") return mockUseDataTables();
    throw new Error(`Unexpected query: ${ref._path}`);
  }),
  useHostMutation: hostMutationMock(() => ({ mutateAsync: vi.fn() })),
}));

vi.mock("@dashframe/engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dashframe/engine")>()),
  resolveEncodingToResultFrame: vi.fn().mockReturnValue({}),
  getMetricDisplayLabel: vi.fn().mockReturnValue(""),
}));

vi.mock("@dashframe/types", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dashframe/types")>()),
  parseEncoding: vi.fn().mockReturnValue(null),
}));

vi.mock("@dashframe/ui", () => ({
  VirtualTable: () => <div role="table" />,
}));

vi.mock("./ReportSwitchers", () => ({
  ReportSwitchers: ({
    fields,
    onChange,
  }: {
    fields: Array<{ name: string }>;
    onChange: (runtime: { measures: string[] }) => void;
  }) => (
    <div aria-label="Switcher fields">
      {fields.map((field) => (
        <span key={field.name}>{field.name}</span>
      ))}
      <button type="button" onClick={() => onChange({ measures: ["revenue"] })}>
        Revenue only
      </button>
    </div>
  ),
}));

vi.mock("@dashframe/visualization", () => ({
  useChartDensity: () => ({ isChecking: false, density: undefined }),
  Chart: () => null,
  VisualizationProvider: ({ children }: { children: React.ReactNode }) =>
    children,
  useVisualization: vi.fn().mockReturnValue({ error: null }),
}));

vi.mock("@wystack/ui-react", () => ({
  ErrorState: ({
    title,
    description,
    retryAction,
  }: {
    title: string;
    description?: string;
    retryAction?: { label: string; onClick: () => void };
  }) => (
    <div role="alert">
      <span>{title}</span>
      <span>{description}</span>
      {retryAction && (
        <button type="button" onClick={retryAction.onClick}>
          {retryAction.label}
        </button>
      )}
    </div>
  ),
  Spinner: () => null,
  Surface: ({ children }: { children: React.ReactNode }) => children,
  Toggle: () => <div data-testid="view-toggle" />,
}));

vi.mock("@wystack/ui-react/icons", () => ({
  DatabaseIcon: () => null,
  ChartIcon: () => null,
  LayersIcon: () => null,
  TableIcon: () => null,
}));

vi.mock("./EngineUnavailableState", () => ({
  EngineUnavailableState: () => null,
}));

// ── Shared fixtures ──────────────────────────────────────────────────────────

const savedFilter = {
  id: "filter-status",
  field: "status",
  operator: "eq" as const,
  value: "active",
};

const savedSort = { field: "created_at", direction: "desc" as const };

const insight: Insight = {
  id: "ins-1",
  name: "Active Orders",
  source: { sourceType: "dataTable", sourceId: "t1" },
  selectedFields: [],
  metrics: [],
  joins: [],
  filters: [savedFilter],
  sorts: [savedSort],
  runtimeControls: {
    filters: [
      {
        key: "status",
        filterId: "filter-status",
        label: "Status",
        allowClear: true,
      },
    ],
    sort: { allowedFieldIds: ["field-created"], maxKeys: 1 },
    limit: { min: 1, max: 100 },
  },
  createdAt: 0,
} as unknown as Insight;

const dataTable = {
  id: "t1",
  fields: [
    {
      id: "field-created",
      name: "Created at",
      columnName: "created_at",
      tableId: "t1",
    },
  ],
} as never;

const viz: Visualization = {
  id: "viz-1",
  name: "Orders Chart",
  insightId: "ins-1",
  visualizationType: "bar",
  encoding: {},
  createdAt: 0,
} as unknown as Visualization;

function setupCommonMocks(currentInsight = insight, currentViz = viz) {
  mockUseChartEngine.mockReturnValue({ engineError: null });
  mockUseVisualizations.mockReturnValue({
    data: [currentViz],
    isLoading: false,
  });
  mockUseInsights.mockReturnValue({ data: [currentInsight] });
  mockUseDataTables.mockReturnValue({ data: [dataTable] });
  mockUseInsightView.mockReturnValue({
    viewName: "v_ins1",
    isReady: true,
    error: null,
    nativeCapable: true,
  });
  mockUseInsightPagination.mockReturnValue({
    fetchData: vi.fn(),
    totalCount: 5,
    columns: [],
    resolvedFields: [],
    isReady: true,
    columnDisplayNames: {},
  });
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("VisualizationDisplay — metric titles", () => {
  it("names a metric's column from the source fields, not the chart's result", async () => {
    const region = {
      id: "field-region",
      name: "Region",
      columnName: "region",
      type: "string",
      tableId: "t1",
    };
    const revenue = {
      id: "field-revenue",
      name: "Revenue",
      columnName: "revenue_usd",
      type: "number",
      tableId: "t1",
    };
    const report = {
      ...insight,
      selectedFields: [region.id],
      metrics: [
        {
          id: "m1",
          name: "",
          sourceTable: "t1",
          columnName: "revenue_usd",
          aggregation: "sum",
        },
      ],
    } as unknown as Insight;
    const { parseEncoding: realParseEncoding } =
      await vi.importActual<typeof import("@dashframe/types")>(
        "@dashframe/types",
      );
    vi.clearAllMocks();
    vi.mocked(parseEncoding).mockImplementation(realParseEncoding);
    vi.mocked(resolveEncodingToResultFrame).mockReturnValue({ y: "metric_m1" });
    try {
      setupCommonMocks(report, {
        ...viz,
        encoding: { x: `field:${region.id}`, y: "metric:m1" },
      } as Visualization);
      mockUseDataTables.mockReturnValue({
        data: [
          {
            ...(dataTable as object),
            name: "Orders",
            dataFrameId: "orders-frame",
            fields: [region, revenue],
          },
        ],
      });
      mockUseInsightPagination.mockReturnValue({
        fetchData: vi.fn(),
        totalCount: 4,
        columns: [],
        // The chart's result holds only what it draws, under its alias.
        resolvedFields: [
          { ...region, columnName: fieldIdToColumnAlias(region.id) },
        ],
        isReady: true,
        columnDisplayNames: {},
      });

      render(<VisualizationDisplay visualizationId="viz-1" />);

      expect(getMetricDisplayLabel).toHaveBeenCalledWith(
        expect.objectContaining({ id: "m1" }),
        expect.arrayContaining([
          expect.objectContaining({
            name: "Revenue",
            columnName: "revenue_usd",
          }),
        ]),
      );
    } finally {
      vi.mocked(parseEncoding).mockReturnValue(null);
      vi.mocked(resolveEncodingToResultFrame).mockReturnValue({});
    }
  });
});

describe("VisualizationDisplay — declared runtime controls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupCommonMocks();
  });

  it("offers unselected declared dimensions after reopening a saved report", async () => {
    const report = {
      ...insight,
      selectedFields: ["field-date", "field-channel"],
      runtimeControls: {
        dimensions: {
          allowedIds: ["field-date", "field-channel", "field-country"],
          maxSelected: 2,
        },
      },
    } as Insight;
    const reportTable = {
      ...dataTable,
      name: "Orders",
      dataFrameId: "orders-frame",
      fields: [
        {
          id: "field-date",
          name: "Date",
          columnName: "date",
          type: "date",
          tableId: "t1",
        },
        {
          id: "field-channel",
          name: "Channel",
          columnName: "channel",
          type: "string",
          tableId: "t1",
        },
        {
          id: "field-country",
          name: "Country",
          columnName: "country",
          type: "string",
          tableId: "t1",
        },
      ],
    };
    setupCommonMocks(report);
    mockUseDataTables.mockReturnValue({ data: [reportTable] });
    mockUseInsightPagination.mockReturnValue({
      fetchData: vi.fn(),
      totalCount: 5,
      columns: [],
      // The materialized result contains only currently selected dimensions.
      resolvedFields: reportTable.fields.slice(0, 2),
      isReady: true,
      columnDisplayNames: {},
    });

    render(<VisualizationDisplay visualizationId="viz-1" />);

    expect(await screen.findByText("Country")).toBeTruthy();
  });

  it("surfaces canonical runtime failures before requesting a chart presentation", async () => {
    const user = userEvent.setup({ delay: null });
    const retry = vi.fn();
    mockUseInsightPagination.mockImplementation(
      (options: { runtime?: { measures?: string[] } }) =>
        options.runtime?.measures
          ? {
              fetchData: vi.fn(),
              totalCount: 0,
              columns: [],
              resolvedFields: [],
              isReady: false,
              error: "Revenue could not be calculated.",
              retry,
              columnDisplayNames: {},
            }
          : {
              fetchData: vi.fn(),
              totalCount: 5,
              columns: [],
              resolvedFields: [],
              isReady: true,
              error: null,
              retry,
              columnDisplayNames: {},
            },
    );
    mockUseInsights.mockReturnValue({
      data: [
        {
          ...insight,
          // The viewer may only request a measure the author offered.
          runtimeControls: {
            ...insight.runtimeControls,
            measures: { allowedIds: ["revenue"], maxSelected: 1 },
          },
        },
      ],
    });
    render(<VisualizationDisplay visualizationId="viz-1" />);
    expect(await screen.findByText("Revenue only")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Revenue only" }));

    expect(
      await screen.findByText("Revenue could not be calculated."),
    ).toBeTruthy();
    expect(mockUseInsightView).toHaveBeenLastCalledWith(null, {
      runtime: { measures: ["revenue"] },
      presentation: undefined,
    });
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("maps declared filter, sort, and limit values to one typed runtime input", () => {
    expect(
      resolveDashboardRuntime(insight, [dataTable], {
        filters: [{ ...savedFilter, value: "paused" }],
        sorts: [{ field: "created_at", direction: "asc" }],
        limit: 25,
      }),
    ).toEqual({
      runtime: {
        filters: { status: "paused" },
        sort: [{ fieldId: "field-created", direction: "asc" }],
        limit: 25,
      },
    });
  });

  it("maps a shared field control and its cleared value to the declared filter", () => {
    for (const cleared of [false, true]) {
      expect(
        resolveDashboardRuntime(insight, [dataTable], {
          filters: [
            { field: "status", operator: "eq", value: "paused", cleared },
          ],
        }),
      ).toEqual({
        runtime: { filters: { status: cleared ? null : "paused" } },
      });
    }
  });

  it("sends a boolean control as text only to a boolean column saved as text", () => {
    // The filter editor saves a boolean column's value as text, while a
    // boolean control sends a boolean.  On a boolean column the tile sends it
    // as text, or the host would refuse it and keep the saved "true"
    // predicate; on any other column the host refuses it and the tile runs
    // its saved filter.
    const typedTable = {
      id: "t1",
      fields: [
        { id: "field-paid", name: "Paid", columnName: "paid", type: "boolean" },
        { id: "field-note", name: "Note", columnName: "note", type: "string" },
        { id: "field-due", name: "Due", columnName: "due", type: "date" },
      ],
    } as never;
    const wrapped = (v: string) => ({ kind: "value", v });
    // [case, saved field, control's column, saved value, runs as text]
    const cases: [string, string, string, unknown, boolean][] = [
      ["boolean", "paid", "paid", "true", true],
      ["boolean, wrapped operand", "paid", "paid", wrapped("true"), true],
      [
        "boolean, alias",
        fieldIdToColumnAlias("field-paid"),
        "paid",
        "true",
        true,
      ],
      ["text", "note", "note", "yes", false],
      ["text holding true", "note", "note", "true", false],
      ["date", "due", "due", "2026-01-02", false],
      ["date, wrapped operand", "due", "due", wrapped("2026-01-02"), false],
      ["untyped true", "unlisted", "unlisted", "TRUE", true],
      ["untyped date", "unlisted", "unlisted", "2026-01-02", false],
    ];
    for (const [label, field, column, value, runs] of cases) {
      const saved = {
        ...insight,
        filters: [{ ...savedFilter, field, value }],
      } as Insight;
      for (const control of [true, false])
        expect({
          label,
          ...resolveDashboardRuntime(saved, [typedTable], {
            filters: [{ field: column, operator: "eq", value: control }],
          }),
        }).toEqual({
          label,
          runtime: { filters: runs ? { status: String(control) } : {} },
        });
    }
  });

  it("maps a raw shared-control field to a declared alias-form filter", () => {
    const aliased = {
      ...insight,
      filters: [
        {
          ...savedFilter,
          field: fieldIdToColumnAlias("field-created"),
        },
      ],
    } as Insight;
    expect(
      resolveDashboardRuntime(aliased, [dataTable], {
        filters: [{ field: "created_at", operator: "eq", value: "paused" }],
      }),
    ).toEqual({ runtime: { filters: { status: "paused" } } });
  });

  it("resolves an insight-sourced synthesized field with the authoring catalog", () => {
    const metricId = "metric-revenue";
    const upstream = {
      ...insight,
      id: "upstream",
      filters: [],
      metrics: [
        {
          id: metricId,
          name: "Revenue",
          sourceTable: "t1",
          aggregation: "sum",
          columnName: "created_at",
        },
      ],
      runtimeControls: undefined,
    } as Insight;
    const derived = {
      ...insight,
      id: "derived",
      source: { sourceType: "insight", sourceId: upstream.id },
      filters: [
        {
          id: "revenue-filter",
          field: fieldIdToColumnAlias(metricId),
          operator: "eq",
          value: 100,
        },
      ],
      runtimeControls: {
        filters: [
          {
            key: "revenue",
            filterId: "revenue-filter",
            label: "Revenue",
            allowClear: true,
          },
        ],
      },
    } as Insight;

    expect(
      resolveDashboardRuntime(
        derived,
        [dataTable],
        {
          filters: [
            {
              field: metricIdToColumnAlias(metricId),
              operator: "eq",
              value: 250,
            },
          ],
        },
        [upstream, derived],
      ),
    ).toEqual({ runtime: { filters: { revenue: 250 } } });
  });

  it("ignores ambiguous shared fields, incompatible operators, and a filter changed under its override", () => {
    const ambiguous: Insight = {
      ...insight,
      filters: [
        ...(insight.filters ?? []),
        { ...savedFilter, id: "second-status" },
      ],
      runtimeControls: {
        filters: [
          ...insight.runtimeControls!.filters!,
          { key: "second", filterId: "second-status", label: "Second status" },
        ],
      },
    };
    const paused = {
      field: "status",
      operator: "eq",
      value: "paused",
    } as const;
    // The declaration survives, but the Insight changed the saved filter: the
    // host would refuse the held value, so the tile keeps the saved predicate.
    const nowIn = {
      ...insight,
      filters: [{ ...savedFilter, operator: "in", value: ["active"] }],
    } as Insight;
    const noClear = {
      ...insight,
      runtimeControls: {
        filters: [{ key: "status", filterId: savedFilter.id, label: "Status" }],
      },
    } as Insight;
    // A required filter is left without a value, as on a tile that never
    // held an override: the host asks for one, and the popover offers Pin.
    const nowRequiredIn = {
      ...nowIn,
      runtimeControls: {
        filters: [
          {
            key: "status",
            filterId: savedFilter.id,
            label: "Status",
            required: true,
          },
        ],
      },
    } as Insight;
    for (const [target, override] of [
      [ambiguous, paused],
      [insight, { ...paused, operator: "ne" }],
      [nowIn, { ...paused, id: savedFilter.id }],
      [noClear, { ...paused, id: savedFilter.id, value: null, cleared: true }],
      [nowRequiredIn, { ...paused, id: savedFilter.id }],
    ] as const) {
      expect(
        resolveDashboardRuntime(target, [dataTable], { filters: [override] }),
      ).toEqual({ runtime: { filters: {} } });
    }
  });

  // Old overrides never stop a tile rendering: the tile runs the Insight's own
  // filter or limit in their place.
  it("ignores a filter or limit the Insight does not declare", () => {
    const filters = [
      { id: "other-filter", field: "region", operator: "eq", value: "west" },
    ] as const;
    for (const [target, limit] of [
      [insight, 500],
      [{ ...insight, runtimeControls: undefined }, 25],
    ] as const) {
      expect(
        resolveDashboardRuntime(target, [dataTable], {
          filters: [...filters],
          limit,
        }),
      ).toEqual({ runtime: { filters: {} } });
    }
  });
});

describe("VisualizationDisplay — report tile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    setupCommonMocks();
  });

  it("shows the saved result only for tiles switched to table", async () => {
    const { rerender } = render(
      <VisualizationDisplay
        visualizationId="viz-1"
        reportId="report-a"
        tileView="table"
      />,
    );
    expect(await screen.findByRole("table")).toBeTruthy();
    rerender(
      <VisualizationDisplay visualizationId="viz-1" reportId="report-a" />,
    );
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("says a tile's saved view was deleted instead of loading forever", async () => {
    mockUseVisualizations.mockReturnValue({ data: [], isLoading: false });
    render(
      <VisualizationDisplay visualizationId="viz-1" reportId="report-a" />,
    );

    expect(await screen.findByText(/chart was deleted/)).toBeTruthy();
    expect(screen.queryByText("Loading visualization...")).toBeNull();
  });
});
