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
 * - Closing the open tab opens its neighbour, else the report; unfinished work stays on the report.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const {
  mockCommitBatch,
  retireUnowned,
  mockNavigate,
  mockCreateChartInsight,
  mockToastError,
  server,
} = vi.hoisted(() => ({
  mockCommitBatch: vi.fn(),
  retireUnowned: vi.fn().mockResolvedValue(null),
  mockNavigate: vi.fn(),
  mockCreateChartInsight: vi.fn(),
  mockToastError: vi.fn(),
  // What the queries return; `undefined` is still loading.
  server: {
    visualizations: undefined as unknown[] | undefined,
    insights: undefined as unknown[] | undefined,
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
    if (ref._path === "listDrafts") return { data: [] };
    throw new Error(`Unexpected query: ${ref._path}`);
  }),
  useMutation: nativeMutationMock((ref: { _path: string }) => {
    if (ref._path === "retireUnowned") return { mutateAsync: retireUnowned };
    if (ref._path !== "commitBatch")
      throw new Error(`Unexpected mutation: ${ref._path}`);
    return { mutateAsync: mockCommitBatch };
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
import { useReportChartTabs } from "@/lib/reports/chart-tabs";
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
  within(screen.getByRole("tablist", { name: "Dashboard and its charts" }));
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
beforeEach(() => {
  vi.clearAllMocks();
  useReportChartTabs.setState({ tabsByReport: {} });

  server.visualizations = [REVENUE, ORDERS];
  server.insights = [];
  mockCommitBatch.mockResolvedValue(null);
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
    screen.getByRole("tabpanel", { name: "Dashboard" });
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

  it("recovers from the report in a fresh session and closing only removes the tab", async () => {
    const user = userEvent.setup();
    const chart = {
      id: "insight",
      name: "Sales",
      unfinishedChart: {
        reportId: REPORT_ID,
        chartId: "unfinished",
        revision: 2,
      },
    };
    server.insights = undefined;
    const page = render(<Page initialChart="unfinished" />);
    expect(retireUnowned).not.toHaveBeenCalled();
    server.insights = [
      chart,
      {
        ...chart,
        id: "other",
        unfinishedChart: { ...chart.unfinishedChart, reportId: "other" },
      },
    ];
    page.rerender(<Page initialChart="unfinished" />);
    await screen.findByText("Editing unfinished");
    await user.click(tabs().getByRole("button", { name: "Close Sales" }));
    await expectUrl("");
    expect(storedTabs()).toEqual([]);
    expect(mockCommitBatch).not.toHaveBeenCalled();
    page.unmount();
    const fresh = render(<Page />);
    await user.click(
      screen.getByRole("button", { name: "Unfinished charts (1)" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Sales" }));
    await screen.findByText("Editing unfinished");
    server.insights = [{ id: "insight", name: "Sales" }];
    fresh.rerender(<Page />);
    await expectUrl("");
    expect(tabLabels()).toEqual([REPORT.name]);
    expect(mockCommitBatch).not.toHaveBeenCalled();
  });
});
