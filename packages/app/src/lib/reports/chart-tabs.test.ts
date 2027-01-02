import type { DashboardItem, InsightMetric, UUID } from "@dashframe/types";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import {
  buildLandChartCommands,
  buildAddTileCommands,
  NEW_CHART_SIZE,
  planChartDeletion,
  resolveChartTabs,
  useReportChartTabs,
} from "./chart-tabs";

const FIELD = "10000000-0000-4000-8000-000000000001" as UUID;
const METRIC: InsightMetric = {
  id: "10000000-0000-4000-8000-000000000002" as UUID,
  name: "Total revenue",
  sourceTable: "10000000-0000-4000-8000-000000000003" as UUID,
  columnName: "revenue",
  aggregation: "sum",
};

function tile(visualizationId: string, y = 0, height = 6): DashboardItem {
  return {
    id: `item-${visualizationId}` as UUID,
    type: "visualization",
    visualizationId: visualizationId as UUID,
    x: 0,
    y,
    width: 6,
    height,
  };
}

describe("buildAddTileCommands", () => {
  const half = (x: number, y: number) => ({ x, y, width: 6, height: 6 });

  it("saves drawn rows a removed tile left stale, then fills the space seen", () => {
    // The top-right chart was removed: "c" is saved at row 6, drawn at 0.
    const items = [
      { id: "a", ...half(0, 0) },
      { id: "b", ...half(0, 6) },
      { id: "c", ...half(6, 6) },
      { id: "note", x: 0, y: 12, width: 4, height: 3 },
      { id: "d", x: 4, y: 12, width: 6, height: 6 },
    ].map((item) => ({ ...item, id: item.id as UUID }));
    const commands = buildAddTileCommands("report", items, {
      id: "new" as UUID,
      type: "visualization",
      ...NEW_CHART_SIZE,
    });
    expect(commands.map(({ args }) => args)).toMatchObject([
      { itemId: "c", updates: { y: 0 } },
      { item: { id: "new", x: 6, y: 6 } },
    ]);
  });
});

describe("resolveChartTabs", () => {
  it("trusts a server mark over a stale tab and never reopens a retained insight", () => {
    const stale = { id: "new", insightId: "wrong" };
    const current = { id: "new", insightId: "mine", revision: 5 };
    expect(resolveChartTabs([stale], "new", new Set(), [current])).toEqual([
      current,
    ]);
    expect(resolveChartTabs([stale], "new", new Set(), [])).toEqual([]);
  });

  it("treats a new chart whose chart exists as landed, after a reload mid-landing", () => {
    const fresh = { id: "new-1", insightId: "insight-1" };
    expect(resolveChartTabs([fresh], "new-1", new Set(["new-1"]))).toEqual([
      { id: "new-1" },
    ]);
  });
});

describe("buildLandChartCommands", () => {
  const report = {
    id: "report-1" as UUID,
    items: [tile("other", 0, 4), tile("lowest", 4, 6)],
  };

  it("puts a horizontal bar's groups on the vertical axis", () => {
    const [create] = buildLandChartCommands({
      chartId: "chart-1",
      report,
      insight: {
        id: "insight-1" as UUID,
        selectedFields: [FIELD],
        metrics: [METRIC],
      },
      name: "Total revenue by region",
      chartType: "barX",
    });
    expect(create!.args).toMatchObject({
      visualizationType: "barX",
      encoding: { x: `metric:${METRIC.id}`, y: `field:${FIELD}` },
    });
  });
});

describe("planChartDeletion", () => {
  const CHART = { id: "chart-1" as UUID, insightId: "insight-1" as UUID };
  const chartOn = (id: string, insightId: string) => ({
    id: id as UUID,
    insightId: insightId as UUID,
  });
  const insightOn = (
    id: string,
    sourceId = "table-1",
    sourceType = "dataTable",
  ) =>
    ({ id, source: { sourceType, sourceId } }) as Parameters<
      typeof planChartDeletion
    >[0]["insights"][number];
  const report = (id: string, items: DashboardItem[]) => ({
    id: id as UUID,
    items,
  });
  const deleteNode = (id: string) => ({ path: "deleteNode", args: { id } });
  const deleteIfUnused = (id: string) => ({
    path: "deleteNode",
    args: { id, ifUnused: true },
  });
  const reports = [
    report("report-1", [
      tile("chart-1"),
      { ...tile("chart-1"), id: "item-fanned-out" as UUID },
      tile("chart-2"),
    ]),
    report("report-2", [tile("chart-2")]),
    report("report-3", [tile("chart-1")]),
  ];

  it("deletes the chart and, if still unused at commit, its insight; the server removes the tiles", () => {
    const deletion = planChartDeletion({
      chart: CHART,
      reportId: "report-1",
      reports,
      visualizations: [CHART, chartOn("chart-2", "insight-2")],
      insights: [insightOn("insight-1"), insightOn("insight-2")],
    });

    expect(deletion.commands).toEqual([
      deleteNode("chart-1"),
      deleteIfUnused("insight-1"),
    ]);
    expect(deletion).toMatchObject({
      reportCount: 2,
      onThisReport: true,
      deletesInsight: true,
    });
  });
});

describe("useReportChartTabs", () => {
  beforeEach(() => useReportChartTabs.setState({ tabsByReport: {} }));

  it("retires legacy recovery records without replaying pending closes", async () => {
    const key = "dashframe:report-chart-tabs";
    sessionStorage.setItem(
      key,
      JSON.stringify({
        version: 0,
        state: {
          tabsByReport: {
            r: [
              { id: "saved" },
              { id: "unowned", insightId: "legacy" },
              { id: "pending", insightId: "another", closing: true },
            ],
          },
        },
      }),
    );
    await useReportChartTabs.persist.rehydrate();
    expect(useReportChartTabs.getState().tabsByReport.r).toEqual([
      { id: "saved" },
    ]);
    expect(sessionStorage.getItem(key)).not.toContain("legacy");
  });

  it("keeps a new chart's picked type through a reload, and drops it on landing", async () => {
    const { open, setChartType } = useReportChartTabs.getState();
    open("report-1", { id: "new", insightId: "insight-1" });
    setChartType("report-1", "new", "line");

    // A reload starts from empty module state and restores the tabs from
    // session storage.
    const KEY = "dashframe:report-chart-tabs";
    const saved = sessionStorage.getItem(KEY);
    expect(saved).toContain('"chartType":"line"');
    useReportChartTabs.setState({ tabsByReport: {} });
    sessionStorage.setItem(KEY, saved!);
    await useReportChartTabs.persist.rehydrate();
    expect(useReportChartTabs.getState().tabsByReport["report-1"]).toEqual([
      { id: "new", insightId: "insight-1", chartType: "line" },
    ]);

    useReportChartTabs.getState().setChartType("report-1", "new", undefined);
    expect(useReportChartTabs.getState().tabsByReport["report-1"]).toEqual([
      { id: "new", insightId: "insight-1" },
    ]);
    useReportChartTabs.getState().setChartType("report-1", "new", "barX");
    useReportChartTabs.getState().land("report-1", "new");
    expect(useReportChartTabs.getState().tabsByReport["report-1"]).toEqual([
      { id: "new" },
    ]);
  });
});
