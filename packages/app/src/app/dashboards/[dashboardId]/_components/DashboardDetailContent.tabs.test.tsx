import {
  nativeMutationMock,
  nativeQueryMocks,
} from "@/test/native-query-fixture";
/**
 * DashboardDetailContent — charts edited in tabs inside the report.
 *
 * - The report is the first tab and cannot be closed; each chart opened
 *   from a tile is a closable tab after it.
 * - The open tab lives in the URL (here, in state): a link to a chart opens
 *   it, a link to a chart that is gone opens the report.
 * - Closing the open tab opens its neighbour, else the report; closing a new
 *   chart that never reached the report discards the insight it was built on.
 * - A new chart is the server's to keep until it lands: the caller's
 *   unfinished charts come back as tabs, and only the page holding a chart's
 *   lock shows it.
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const {
  mockCommitBatch,
  mockDiscard,
  mockClaim,
  mockNavigate,
  mockCreateChartInsight,
  mockToastError,
  server,
} = vi.hoisted(() => ({
  mockCommitBatch: vi.fn(),
  mockDiscard: vi.fn(),
  mockClaim: vi.fn(),
  mockNavigate: vi.fn(),
  mockCreateChartInsight: vi.fn(),
  mockToastError: vi.fn(),
  // What the queries return; `undefined` is still loading.
  server: {
    visualizations: undefined as unknown[] | undefined,
    insights: undefined as unknown[] | undefined,
    /** The caller's unfinished charts on the report. */
    unfinished: undefined as
      | { insightId: string; chartId: string }[]
      | undefined,
  },
}));

const REPORT_ID = "report-1";
const REVENUE = {
  id: "chart-revenue",
  name: "Revenue by region",
  insightId: "insight-1",
  visualizationType: "barY",
  encoding: {},
  spec: {},
};
const ORDERS = {
  id: "chart-orders",
  name: "Orders by month",
  insightId: "insight-1",
  visualizationType: "line",
  encoding: {},
  spec: {},
};
const REPORT = {
  id: REPORT_ID,
  name: "Weekly sales",
  items: [
    {
      id: "item-1",
      type: "visualization",
      visualizationId: REVENUE.id,
      x: 0,
      y: 0,
      width: 6,
      height: 6,
    },
    {
      id: "item-2",
      type: "visualization",
      visualizationId: ORDERS.id,
      x: 6,
      y: 0,
      width: 6,
      height: 6,
    },
  ],
  controls: [],
};

vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  ...nativeQueryMocks((ref: { _path: string }) => {
    if (ref._path === "listDashboards") return { data: [REPORT] };
    if (ref._path === "listVisualizations")
      return { data: server.visualizations };
    if (ref._path === "listInsights") return { data: server.insights };
    if (ref._path === "listDataTables") return { data: [] };
    if (ref._path === "list") return { data: server.unfinished };
    throw new Error(`Unexpected query: ${ref._path}`);
  }),
  useMutation: nativeMutationMock((ref: { _path: string }) => {
    if (ref._path === "commitBatch") return { mutateAsync: mockCommitBatch };
    if (ref._path === "discard") return { mutateAsync: mockDiscard };
    if (ref._path === "claim") return { mutateAsync: mockClaim };
    throw new Error(`Unexpected mutation: ${ref._path}`);
  }),
}));

vi.mock("sonner", () => ({
  toast: { error: mockToastError, success: vi.fn() },
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useNavigate: () => mockNavigate,
}));

vi.mock("@/hooks/useCreateInsight", () => ({
  useCreateInsight: () => ({ createChartInsight: mockCreateChartInsight }),
}));

// The table picker is covered on its own; here it offers one table.
vi.mock("@/components/data-sources/DataPickerModal", () => ({
  DataPickerModal: ({
    isOpen,
    onTableSelect,
  }: {
    isOpen: boolean;
    onTableSelect: (tableId: string, tableName: string) => unknown;
  }) =>
    isOpen ? (
      <button type="button" onClick={() => onTableSelect("table-1", "orders")}>
        Pick orders
      </button>
    ) : null,
}));

// The grid's layout engine is not under test: each tile is its Edit button.
vi.mock("@/components/dashboards/DashboardGrid", () => ({
  DashboardGrid: ({
    dashboard,
    onEditChart,
  }: {
    dashboard: typeof REPORT;
    onEditChart: (id: string) => void;
  }) => (
    <div>
      {dashboard.items.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => onEditChart(item.visualizationId)}
        >
          Edit {item.visualizationId}
        </button>
      ))}
    </div>
  ),
}));

// The workbench is covered on its own; here a chart tab just names its chart.
vi.mock("@/components/dashboards/ReportChartTab", () => ({
  ReportChartTab: ({ tab }: { tab: { id: string } }) => <p>Editing {tab.id}</p>,
}));

import {
  TopBarTabsProvider,
  useRegisteredTopBarTabs,
} from "@/components/shell/topbar-tabs";
import { PlatformProvider } from "@/lib/platform";
import { releaseAllChartLocks } from "@/lib/reports/new-chart-locks";
import { installFakeLocks } from "@/test/fake-locks";
import {
  chartCreating,
  chartLanding,
  useChartWrites,
  useReportChartTabs,
} from "@/lib/reports/chart-tabs";
import DashboardDetailContent from "./DashboardDetailContent";

/** Mirrors the top-bar slot: what the page registered, as clickable tabs. */
function TopBarProbe() {
  const tabs = useRegisteredTopBarTabs();
  if (!tabs) return <p data-testid="no-tabs" />;
  return (
    <div role="tablist" aria-label={tabs.label}>
      {tabs.tabs.map((tab) => (
        <span key={tab.id}>
          <button
            type="button"
            role="tab"
            aria-selected={tab.id === tabs.activeId}
            onClick={() => tabs.onSelect(tab.id)}
          >
            {tab.label}
          </button>
          {tab.closable && (
            <button type="button" onClick={() => tabs.onClose?.(tab.id)}>
              Close {tab.label}
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

/** The route's part: the open chart lives in the URL, here in state. */
function Page({ initialChart = null }: { initialChart?: string | null }) {
  const [chart, setChart] = useState<string | null>(initialChart);
  return (
    <PlatformProvider>
      <output data-testid="url-chart">{chart ?? ""}</output>
      <TopBarTabsProvider>
        <TopBarProbe />
        <DashboardDetailContent
          dashboardId={REPORT_ID}
          chartId={chart}
          onSelectChart={(id) =>
            // Like the router, the URL changes after the click returns.
            setTimeout(() => setChart(id), 0)
          }
        />
      </TopBarTabsProvider>
    </PlatformProvider>
  );
}

const urlChart = () => screen.getByTestId("url-chart").textContent;
const LABELS: Record<string, string> = {
  "": REPORT.name,
  [REVENUE.id]: REVENUE.name,
  [ORDERS.id]: ORDERS.name,
};
// The top bar hears about tabs in an effect, a commit after the URL changes,
// so wait for both.
const expectUrl = (chart: string) =>
  waitFor(() => {
    expect(urlChart()).toBe(chart);
    expect(selectedTab()).toBe(LABELS[chart]);
  });
const tabs = () =>
  within(screen.getByRole("tablist", { name: "Report and its charts" }));
const tabLabels = () =>
  tabs()
    .getAllByRole("tab")
    .map((tab) => tab.textContent);
const selectedTab = () =>
  tabs()
    .getAllByRole("tab")
    .find((tab) => tab.getAttribute("aria-selected") === "true")?.textContent;

const storedTabs = () =>
  useReportChartTabs.getState().tabsByReport[REPORT_ID] ?? [];
/** A new chart's tab, and the server listing it as the caller's. */
const withNewChart = (tab: { insightId: string } & Record<string, unknown>) => {
  useReportChartTabs.setState({
    tabsByReport: { [REPORT_ID]: [{ id: "new-chart", ...tab }] },
  });
  server.unfinished = [{ insightId: tab.insightId, chartId: "new-chart" }];
};
const discards = () => mockDiscard.mock.calls;

beforeEach(() => {
  vi.clearAllMocks();
  releaseAllChartLocks();
  useReportChartTabs.setState({ tabsByReport: {} });
  useChartWrites.setState({ creating: new Set(), landing: new Set() });
  server.visualizations = [REVENUE, ORDERS];
  server.insights = [];
  server.unfinished = [];
  mockCommitBatch.mockResolvedValue(null);
  // Like the server, a discard takes the chart off the caller's list before
  // it resolves.
  mockDiscard.mockImplementation(async ({ chartId }: { chartId: string }) => {
    server.unfinished = server.unfinished?.filter(
      (chart) => chart.chartId !== chartId,
    );
    return null;
  });
  mockClaim.mockResolvedValue(false);
});

describe("DashboardDetailContent — chart tabs", () => {
  it("opens a tile's chart as a closable tab and puts it in the URL", async () => {
    const user = userEvent.setup();
    render(<Page />);

    await user.click(
      screen.getByRole("button", { name: `Edit ${REVENUE.id}` }),
    );

    await expectUrl(REVENUE.id);
    expect(tabLabels()).toEqual(["Weekly sales", "Revenue by region"]);
    expect(selectedTab()).toBe("Revenue by region");
    screen.getByText(`Editing ${REVENUE.id}`);
    tabs().getByRole("button", { name: "Close Revenue by region" });

    // The report tab brings the report back; the chart stays open.
    await user.click(tabs().getByRole("tab", { name: "Weekly sales" }));
    await expectUrl("");
    expect(tabLabels()).toEqual(["Weekly sales", "Revenue by region"]);
    screen.getByRole("tabpanel", { name: "Report" });
  });

  it("opens the chart a link names, and the report for a chart that is gone", async () => {
    const { unmount } = render(<Page initialChart={ORDERS.id} />);
    expect(selectedTab()).toBe("Orders by month");
    screen.getByText(`Editing ${ORDERS.id}`);
    unmount();

    useReportChartTabs.setState({ tabsByReport: {} });
    render(<Page initialChart="deleted-chart" />);
    await expectUrl("");
    expect(tabLabels()).toEqual(["Weekly sales"]);
  });

  it("closes the open tab to its neighbour, then to the report", async () => {
    const user = userEvent.setup();
    render(<Page />);
    await user.click(
      screen.getByRole("button", { name: `Edit ${REVENUE.id}` }),
    );
    await user.click(tabs().getByRole("tab", { name: "Weekly sales" }));
    await user.click(screen.getByRole("button", { name: `Edit ${ORDERS.id}` }));
    await user.click(tabs().getByRole("tab", { name: "Revenue by region" }));

    await user.click(
      tabs().getByRole("button", { name: "Close Revenue by region" }),
    );
    await expectUrl(ORDERS.id);
    expect(tabLabels()).toEqual(["Weekly sales", "Orders by month"]);

    await user.click(
      tabs().getByRole("button", { name: "Close Orders by month" }),
    );
    await expectUrl("");
    expect(tabLabels()).toEqual(["Weekly sales"]);
    expect(mockCommitBatch).not.toHaveBeenCalled();
  });

  it("discards the insight of a new chart closed before it reached the report", async () => {
    const user = userEvent.setup();
    server.insights = [{ id: "draft-insight", name: "orders" }];
    withNewChart({ insightId: "draft-insight" });
    render(<Page initialChart="new-chart" />);
    expect(tabLabels()).toEqual(["Weekly sales", "Untitled chart"]);

    await user.click(
      tabs().getByRole("button", { name: "Close Untitled chart" }),
    );

    await expectUrl("");
    // The server keeps the insight if something was built on it meanwhile.
    expect(mockDiscard).toHaveBeenCalledWith({
      insightId: "draft-insight",
      chartId: "new-chart",
    });
    await waitFor(() => expect(storedTabs()).toEqual([]));
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("keeps the insight of a new chart whose landing is still in flight", async () => {
    const user = userEvent.setup();
    withNewChart({ insightId: "draft-insight" });
    chartLanding.start("new-chart");
    try {
      render(<Page initialChart="new-chart" />);
      await user.click(
        tabs().getByRole("button", { name: "Close Untitled chart" }),
      );
      await expectUrl("");
      expect(discards()).toHaveLength(0);
    } finally {
      chartLanding.finish("new-chart");
    }
  });

  it("never discards a landed chart while the charts are still loading", async () => {
    const user = userEvent.setup();
    // The landing committed, then the page reloaded before the tab heard.
    withNewChart({ insightId: "insight-new" });
    server.visualizations = undefined;
    const { rerender } = render(<Page initialChart="new-chart" />);

    await user.click(
      tabs().getByRole("button", { name: "Close Untitled chart" }),
    );
    expect(discards()).toHaveLength(0);

    // Landing cleared the chart off the caller's unfinished ones.
    server.visualizations = [
      REVENUE,
      ORDERS,
      { ...REVENUE, id: "new-chart", insightId: "insight-new" },
    ];
    server.unfinished = [];
    rerender(<Page initialChart="new-chart" />);

    await waitFor(() => expect(storedTabs()).toEqual([]));
    expect(discards()).toHaveLength(0);
  });

  it("discards a new chart closed mid-landing once the landing fails", async () => {
    const user = userEvent.setup();
    withNewChart({ insightId: "draft-insight" });
    server.insights = [{ id: "draft-insight", name: "orders" }];
    act(() => chartLanding.start("new-chart"));
    render(<Page initialChart="new-chart" />);

    await user.click(
      tabs().getByRole("button", { name: "Close Untitled chart" }),
    );
    await expectUrl("");
    expect(discards()).toHaveLength(0);
    expect(storedTabs()).toEqual([
      { id: "new-chart", insightId: "draft-insight", closing: true },
    ]);

    // The landing batch rejects: nothing reached the report.
    act(() => chartLanding.finish("new-chart"));

    await waitFor(() => expect(discards()).toHaveLength(1));
    expect(discards()[0]![0]).toEqual({
      insightId: "draft-insight",
      chartId: "new-chart",
    });
    await waitFor(() => expect(storedTabs()).toEqual([]));
  });

  it("finishes the close of a new chart whose landing then succeeds", async () => {
    const user = userEvent.setup();
    withNewChart({ insightId: "draft-insight" });
    act(() => chartLanding.start("new-chart"));
    render(<Page initialChart="new-chart" />);

    await user.click(
      tabs().getByRole("button", { name: "Close Untitled chart" }),
    );
    act(() => {
      server.unfinished = [];
      useReportChartTabs.getState().land(REPORT_ID, "new-chart");
      chartLanding.finish("new-chart");
    });

    expect(storedTabs()).toEqual([]);
    expect(discards()).toHaveLength(0);
  });

  it("keeps a new chart's tab when discarding its insight fails, and retries", async () => {
    const user = userEvent.setup();
    withNewChart({ insightId: "draft-insight" });
    server.insights = [{ id: "draft-insight", name: "orders" }];
    mockDiscard.mockRejectedValueOnce(new Error("write failed"));
    render(<Page initialChart="new-chart" />);

    await user.click(
      tabs().getByRole("button", { name: "Close Untitled chart" }),
    );

    await waitFor(() =>
      expect(tabLabels()).toEqual(["Weekly sales", "Untitled chart"]),
    );
    expect(storedTabs()).toEqual([
      { id: "new-chart", insightId: "draft-insight" },
    ]);
    expect(mockToastError).toHaveBeenCalledWith(
      "Couldn't discard the new chart",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Try again" }),
      }),
    );

    // Try again sends the discard again; this time it goes through.
    const [, { action }] = mockToastError.mock.calls[0] as [
      string,
      { action: { onClick: () => void } },
    ];
    act(() => action.onClick());
    await waitFor(() => expect(discards()).toHaveLength(2));
    await waitFor(() => expect(storedTabs()).toEqual([]));
  });

  it("closes a new chart whose insight was deleted elsewhere", async () => {
    const user = userEvent.setup();
    withNewChart({ insightId: "deleted-insight" });
    const { rerender } = render(<Page initialChart="new-chart" />);
    await user.click(
      tabs().getByRole("button", { name: "Close Untitled chart" }),
    );
    // Deleted before the close was decided: nothing of it is left.
    server.unfinished = [];
    rerender(<Page initialChart="new-chart" />);

    await waitFor(() => expect(storedTabs()).toEqual([]));
  });

  it("records a new chart's tab before its insight is created", async () => {
    const user = userEvent.setup();
    let finishCreate: (id: string | null) => void = () => {};
    mockCreateChartInsight.mockImplementation(
      (
        _tableId: string,
        _tableName: string,
        id: string,
        chart: { reportId: string; chartId: string },
      ) => {
        // The record exists before the create is sent, under the chart id
        // the server marks the insight with.
        expect(storedTabs()).toEqual([
          { id: chart.chartId, insightId: id, creating: true },
        ]);
        expect(chart.reportId).toBe(REPORT_ID);
        return new Promise((resolve) => {
          finishCreate = resolve;
        });
      },
    );
    render(<Page />);

    await user.click(screen.getByRole("button", { name: "Add item" }));
    await user.click(await screen.findByRole("menuitem", { name: /Chart/ }));
    await user.click(screen.getByRole("button", { name: "Pick orders" }));
    expect(mockCreateChartInsight).toHaveBeenCalledTimes(1);
    const [{ insightId }] = storedTabs() as [{ insightId: string }];

    // Listed on the server as the caller's: the tab is a new chart now.
    server.insights = [{ id: insightId, name: "orders" }];
    server.unfinished = [{ insightId, chartId: storedTabs()[0]!.id }];
    await act(async () => finishCreate(insightId));
    await waitFor(() =>
      expect(storedTabs()).toEqual([{ id: expect.any(String), insightId }]),
    );
    expect(chartCreating.isPending(storedTabs()[0]!.id)).toBe(false);
  });

  it("keeps a tab whose create a reload interrupted out of sight, and its link, until the create lands", async () => {
    withNewChart({ insightId: "insight-new", creating: true });
    server.unfinished = [];
    const { rerender } = render(<Page initialChart="new-chart" />);

    // Not listed: the create may never have been sent, or may commit late.
    await act(async () => {});
    expect(tabLabels()).toEqual(["Weekly sales"]);
    expect(urlChart()).toBe("new-chart");
    expect(storedTabs()).toHaveLength(1);

    // It commits late: the chart is found and opens where the link pointed.
    server.insights = [{ id: "insight-new", name: "orders" }];
    server.unfinished = [{ insightId: "insight-new", chartId: "new-chart" }];
    rerender(<Page initialChart="new-chart" />);
    await waitFor(() =>
      expect(storedTabs()).toEqual([
        { id: "new-chart", insightId: "insight-new" },
      ]),
    );
    await waitFor(() =>
      expect(tabLabels()).toEqual(["Weekly sales", "Untitled chart"]),
    );
    expect(selectedTab()).toBe("Untitled chart");
  });
});

describe("DashboardDetailContent — unfinished charts", () => {
  it("brings back the caller's unfinished chart after the session ended", async () => {
    server.insights = [{ id: "insight-new", name: "orders" }];
    server.unfinished = [{ insightId: "insight-new", chartId: "new-chart" }];
    render(<Page initialChart="new-chart" />);

    await waitFor(() =>
      expect(tabLabels()).toEqual(["Weekly sales", "Untitled chart"]),
    );
    expect(storedTabs()).toEqual([
      { id: "new-chart", insightId: "insight-new" },
    ]);
    expect(selectedTab()).toBe("Untitled chart");
  });

  it("shows a new chart in one page of the browser at a time", async () => {
    const locks = installFakeLocks();
    try {
      server.insights = [{ id: "insight-new", name: "orders" }];
      withNewChart({ insightId: "insight-new" });
      // A duplicated tab, or a reload whose old page has not gone yet.
      const closeOtherPage = locks.holdElsewhere(
        "dashframe:new-chart:new-chart",
      );
      render(<Page initialChart="new-chart" />);
      await act(async () => {});
      expect(tabLabels()).toEqual(["Weekly sales"]);
      // The link waits for the chart rather than falling back.
      expect(urlChart()).toBe("new-chart");
      expect(discards()).toHaveLength(0);

      act(() => closeOtherPage());
      await waitFor(() =>
        expect(tabLabels()).toEqual(["Weekly sales", "Untitled chart"]),
      );
      expect(selectedTab()).toBe("Untitled chart");
    } finally {
      locks.uninstall();
    }
  });

  it("keeps a link to the caller's chart that another page of this browser holds", async () => {
    const locks = installFakeLocks();
    try {
      // A second page with a fresh session: no tab of its own yet.
      server.insights = [{ id: "insight-new", name: "orders" }];
      server.unfinished = [{ insightId: "insight-new", chartId: "new-chart" }];
      const closeOtherPage = locks.holdElsewhere(
        "dashframe:new-chart:new-chart",
      );
      render(<Page initialChart="new-chart" />);
      await waitFor(() => expect(storedTabs()).toHaveLength(1));
      await act(async () => {});
      expect(tabLabels()).toEqual(["Weekly sales"]);
      expect(urlChart()).toBe("new-chart");

      act(() => closeOtherPage());
      await waitFor(() => expect(selectedTab()).toBe("Untitled chart"));
    } finally {
      locks.uninstall();
    }
  });

  it("leaves a chart that is not the caller's alone", async () => {
    // Another account's chart in this session, or an older version's that
    // cannot be proved the caller's: the server refuses the claim.
    server.insights = [{ id: "insight-other", name: "orders" }];
    useReportChartTabs.setState({
      tabsByReport: {
        [REPORT_ID]: [{ id: "new-chart", insightId: "insight-other" }],
      },
    });
    render(<Page initialChart="new-chart" />);

    await expectUrl("");
    expect(mockClaim).toHaveBeenCalledTimes(1);
    expect(tabLabels()).toEqual(["Weekly sales"]);
    expect(storedTabs()).toHaveLength(1);
    expect(discards()).toHaveLength(0);
  });

  it("takes back an older version's chart, with its picked type, once the server confirms it", async () => {
    let confirm: (claimed: boolean) => void = () => {};
    mockClaim.mockImplementation(
      () =>
        new Promise((resolve) => {
          confirm = resolve;
        }),
    );
    server.insights = [{ id: "insight-old", name: "orders" }];
    const legacy = {
      id: "new-chart",
      insightId: "insight-old",
      chartType: "line",
    };
    useReportChartTabs.setState({ tabsByReport: { [REPORT_ID]: [legacy] } });
    const { rerender } = render(<Page initialChart="new-chart" />);

    await waitFor(() =>
      expect(mockClaim).toHaveBeenCalledWith({
        insightId: "insight-old",
        chartId: "new-chart",
        reportId: REPORT_ID,
      }),
    );
    // Undecided: the link waits.
    expect(urlChart()).toBe("new-chart");

    server.unfinished = [{ insightId: "insight-old", chartId: "new-chart" }];
    await act(async () => confirm(true));
    rerender(<Page initialChart="new-chart" />);
    await waitFor(() =>
      expect(tabLabels()).toEqual(["Weekly sales", "Untitled chart"]),
    );
    expect(storedTabs()).toEqual([legacy]);
  });
});
