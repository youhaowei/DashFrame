import { useWebMCPPageStore } from "@/lib/stores/webmcp-page-store";
import type {
  Dashboard,
  DataTable,
  Insight,
  InsightFilter,
  Visualization,
} from "@dashframe/types";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { pageBusy } from "./page-dom";
import {
  createPageTools,
  type PageData,
  type PageToolDependencies,
} from "./page-tools";

const TABLE = {
  id: "table-1",
  name: "Orders",
  dataSourceId: "source-1",
  table: "orders",
  fields: [
    { id: "field-email", name: "Email", tableId: "table-1", type: "string" },
  ],
  metrics: [],
  createdAt: 1,
} as unknown as DataTable;
const INSIGHT = {
  id: "insight-1",
  name: "Revenue",
  source: { sourceType: "dataTable", sourceId: "table-1" },
  selectedFields: [],
  metrics: [],
  createdAt: 1,
} as unknown as Insight;
const CHART = {
  id: "chart-1",
  name: "Revenue chart",
  insightId: "insight-1",
  visualizationType: "barY",
  encoding: {},
  spec: {},
  createdAt: 1,
} as unknown as Visualization;

function dashboard(id: string): Dashboard {
  const place = { x: 0, y: 0, width: 6, height: 6 };
  return {
    id,
    name: id,
    items: [
      {
        id: `${id}-chart`,
        type: "visualization",
        visualizationId: "chart-1",
        ...place,
      },
      { id: `${id}-note`, type: "markdown", content: "Up 4%", ...place },
    ],
    controls: [
      { id: "region", field: "region", defaultValue: "EU", boundInstances: [] },
      { id: "year", field: "year", boundInstances: [] },
    ],
    createdAt: 1,
  } as unknown as Dashboard;
}

function setup(data: Partial<PageData> = {}, busy: string | null = null) {
  const ui = {
    open: vi.fn(async () => ({ route: "/opened" })),
    busy: () => busy,
    highlight: vi.fn(() => 4_000),
    visibleWidgetIds: () => new Set(["dash-b-chart"]),
    announceControls: vi.fn<(name: string, undo: () => void) => void>(),
  } satisfies PageToolDependencies["ui"];
  const amendDraft = vi.fn<PageToolDependencies["amendDraft"]>(async () => ({
    commandCount: 1,
    logSignature: "2",
  }));
  const tools = createPageTools({
    getData: () => ({
      route: "/dashboards/dash-b",
      dataTables: [TABLE],
      insights: [INSIGHT],
      visualizations: [CHART],
      dashboards: [dashboard("dash-a"), dashboard("dash-b")],
      drafts: [
        {
          draftId: "draft-1",
          title: "Split by channel",
          commandCount: 2,
          openFeedbackCount: 1,
        },
      ],
      ...data,
    }),
    readDraft: vi.fn(),
    amendDraft,
    ui,
  });
  const run = async (name: string, input: Record<string, unknown> = {}) =>
    tools.find((tool) => tool.name === name)!.execute(input);
  return { tools, ui, amendDraft, run };
}

type Values = Map<string, InsightFilter["value"]>;

/** The page's own control state, as the dashboard publishes it. */
function openControls(initial: Values, rendersAtOnce = true) {
  const page = { values: initial };
  const publish = () =>
    useWebMCPPageStore.getState().setDashboard({
      dashboardId: "dash-b",
      transientControlValues: Object.fromEntries(page.values),
      controlTypes: { region: "text", year: "number" },
      setTransientControlValues: (next) => {
        page.values = typeof next === "function" ? next(page.values) : next;
        if (rendersAtOnce) publish();
      },
    });
  publish();
  return page;
}

afterEach(() => {
  const store = useWebMCPPageStore.getState();
  store.setDashboard(null);
  store.setInsight(null);
  store.setTable(null);
});

describe("in-page WebMCP tools", () => {
  it("offers no way to publish or discard", () => {
    const names = setup().tools.map(({ name }) => name);
    expect(names).toEqual([
      "whats_on_screen",
      "open_item",
      "set_dashboard_controls",
      "read_draft",
      "revise_draft",
      "show_draft",
      "highlight_widget",
    ]);
  });

  it("describes the open dashboard and which items the person can see", async () => {
    openControls(new Map([["region", "US"]]));
    await expect(setup().run("whats_on_screen")).resolves.toMatchObject({
      openDashboard: {
        id: "dash-b",
        items: [
          {
            id: "dash-b-chart",
            visible: true,
            name: "Revenue chart",
            insightId: "insight-1",
            chartType: "barY",
          },
          { id: "dash-b-note", visible: false, note: "Up 4%" },
        ],
        unsavedControlValues: { region: "US" },
      },
      openDraft: null,
      draftsWaiting: { count: 1, drafts: [{ openFeedbackCount: 1 }] },
    });
  });

  it("describes the open chart with edits that have not finished saving", async () => {
    useWebMCPPageStore.getState().setInsight({
      insightId: "insight-1",
      activeView: { kind: "visualization", visualizationId: "chart-1" },
      pendingSorts: [{ field: "created_at", direction: "desc" }],
    });
    await expect(setup().run("whats_on_screen")).resolves.toMatchObject({
      openInsight: {
        id: "insight-1",
        chart: { id: "chart-1", chartType: "barY" },
        unsaved: { sorts: [{ field: "created_at" }] },
      },
    });
  });

  it("describes the open table, column and draft", async () => {
    useWebMCPPageStore
      .getState()
      .setTable({ tableId: "table-1", selectedFieldId: "field-email" });
    await expect(
      setup({ route: "/drafts/draft-1" }).run("whats_on_screen"),
    ).resolves.toMatchObject({
      openTable: {
        id: "table-1",
        selectedColumn: { name: "Email", sensitivity: "unclassified" },
      },
      openDraft: { id: "draft-1", title: "Split by channel" },
      openDashboard: null,
    });
  });

  it("reports loading instead of claiming nothing is open", async () => {
    await expect(
      setup({ dashboards: undefined }).run("whats_on_screen"),
    ).rejects.toThrow("Dashboards are still loading");
    await expect(
      setup({ drafts: undefined }).run("show_draft", { draftId: "draft-1" }),
    ).rejects.toThrow("Drafts are still loading");
  });

  it("opens a chart on the dashboard already on screen", async () => {
    const { run, ui } = setup();
    await run("open_item", { kind: "chart", id: "chart-1" });
    expect(ui.open).toHaveBeenCalledWith({
      kind: "dashboard",
      dashboardId: "dash-b",
      chartId: "chart-1",
    });
    await expect(
      run("open_item", { kind: "chart", id: "gone" }),
    ).rejects.toThrow("No dashboard shows this chart");
  });

  it("does not move a person who is in the middle of something", async () => {
    const { run, ui } = setup({}, "The person is writing.");
    await expect(
      run("open_item", { kind: "dashboard", id: "dash-a" }),
    ).rejects.toThrow("The person is writing.");
    await expect(run("show_draft", { draftId: "draft-1" })).rejects.toThrow(
      "The person is writing.",
    );
    expect(ui.open).not.toHaveBeenCalled();
  });

  it("counts unsaved text as busy after the focus has left it", () => {
    const box = document.body.appendChild(document.createElement("textarea"));
    expect(pageBusy(document)).toBeNull();
    box.value = "Half a note";
    expect(pageBusy(document)).toContain("unsaved text");
    box.remove();
  });

  it("turns controls in view, and Undo keeps what the person set since", async () => {
    const page = openControls(new Map([["region", "US"]]));
    const { run, ui } = setup();
    await run("set_dashboard_controls", {
      dashboardId: "dash-b",
      values: [{ controlId: "region", value: null }],
    });
    // The control bar's "Include all" is the empty string.
    expect(page.values).toEqual(new Map([["region", ""]]));

    page.values = new Map([...page.values, ["year", 2026]]);
    ui.announceControls.mock.calls[0]![1]();
    expect(page.values).toEqual(
      new Map<string, InsightFilter["value"]>([
        ["region", "US"],
        ["year", 2026],
      ]),
    );

    await run("set_dashboard_controls", {
      dashboardId: "dash-b",
      values: [{ controlId: "region" }],
    });
    expect(page.values.has("region")).toBe(false);
  });

  it("keeps an earlier change the page has not rendered yet", async () => {
    const page = openControls(new Map(), false);
    const { run } = setup();
    for (const change of [
      { controlId: "region", value: "US" },
      { controlId: "year", value: 2026 },
    ])
      await run("set_dashboard_controls", {
        dashboardId: "dash-b",
        values: [change],
      });
    const both = { region: "US", year: 2026 };
    expect(Object.fromEntries(page.values)).toEqual(both);
    expect(
      useWebMCPPageStore.getState().dashboard?.transientControlValues,
    ).toEqual(both);
  });

  it.each([
    [{ dashboardId: "dash-a", values: [{ controlId: "region" }] }, "not open"],
    [
      { dashboardId: "dash-b", values: [{ controlId: "year", value: "2026" }] },
      "takes a number",
    ],
    [
      { dashboardId: "dash-b", values: [{ controlId: "other", value: 1 }] },
      "no such control",
    ],
  ])("refuses control changes it cannot show: %j", async (input, message) => {
    const page = openControls(new Map());
    const { run, ui } = setup();
    await expect(run("set_dashboard_controls", input)).rejects.toThrow(message);
    expect(page.values.size).toBe(0);
    expect(ui.announceControls).not.toHaveBeenCalled();
  });

  it("revises only against the steps the agent read", async () => {
    const { run, amendDraft } = setup();
    await expect(
      run("revise_draft", { draftId: "draft-1", removeSteps: [0] }),
    ).rejects.toThrow("logSignature");
    await run("revise_draft", {
      draftId: "draft-1",
      logSignature: "1",
      removeSteps: [0],
      replies: [{ feedbackId: "f", reply: "Removed it." }],
    });
    expect(amendDraft).toHaveBeenCalledExactlyOnceWith({
      draftId: "draft-1",
      expectedLogSignature: "1",
      removals: [0],
      replies: [{ feedbackId: "f", reply: "Removed it." }],
    });
  });
});
