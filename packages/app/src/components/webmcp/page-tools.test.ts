import { useWebMCPPageStore } from "@/lib/stores/webmcp-page-store";
import type {
  Dashboard,
  DataTable,
  Insight,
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

afterEach(() => {
  const store = useWebMCPPageStore.getState();
  store.setDashboard(null);
  store.setInsight(null);
  store.setTable(null);
});

describe("in-page WebMCP tools", () => {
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
});
