import { describe, expect, it } from "vite-plus/test";
import {
  pendingDraftsByReport,
  type ReportDependencyGraph,
} from "./report-attention";

// r1 and r2 share chart v1 (question q1); r2 also shows v2, whose question q3
// is composed on q2. r3 holds only text.
const graph: ReportDependencyGraph = {
  reports: [
    { id: "r1", items: [{ visualizationId: "v1" }] },
    { id: "r2", items: [{ visualizationId: "v1" }, { visualizationId: "v2" }] },
    { id: "r3", items: [{}] },
  ],
  visualizations: [
    { id: "v1", insightId: "q1" },
    { id: "v2", insightId: "q3" },
  ],
  insights: [
    { id: "q1", source: { sourceType: "dataTable", sourceId: "t1" } },
    { id: "q2", source: { sourceType: "dataTable", sourceId: "t1" } },
    { id: "q3", source: { sourceType: "insight", sourceId: "q2" } },
  ],
};

const run = (commands: { path: string; args: unknown }[]) =>
  Object.fromEntries(
    pendingDraftsByReport(graph, [{ draftId: "d", commands }]),
  );

describe("pendingDraftsByReport", () => {
  it("finds the reports a draft would change, counting its commands", () => {
    const pending = pendingDraftsByReport(graph, [
      {
        draftId: "d1",
        commands: [
          { path: "renameNode", args: { id: "r1", name: "Q4" } },
          {
            path: "addDashboardItemCmd",
            args: { dashboardId: "r1", item: { id: "item-1" } },
          },
          // A chart that is on no report touches no report.
          { path: "setChartType", args: { id: "chart-1" } },
        ],
      },
      {
        draftId: "d2",
        commands: [
          { path: "removeDashboardItemCmd", args: { dashboardId: "r3" } },
          // A later draft on an already-claimed report does not take it over.
          { path: "renameNode", args: { id: "r1", name: "Other" } },
          { path: "deleteNode", args: { id: "unknown" } },
          { path: "redacted", args: null },
        ],
      },
    ]);

    expect(Object.fromEntries(pending)).toEqual({
      r1: { draftId: "d1", changes: 2 },
      r3: { draftId: "d2", changes: 1 },
    });
  });

  it("flags every report that shows a chart the draft edits or deletes", () => {
    expect(
      run([
        { path: "setChartType", args: { id: "v1" } },
        { path: "deleteNode", args: { id: "v1" } },
      ]),
    ).toEqual({
      r1: { draftId: "d", changes: 2 },
      r2: { draftId: "d", changes: 2 },
    });
  });

  it("flags reports whose charts are built on an edited question", () => {
    // Direct question behind a chart, by `id` and by a field edit's `nodeId`.
    expect(
      run([
        { path: "setInsightFilter", args: { id: "q1" } },
        { path: "updateField", args: { nodeId: "q1", fieldId: "f1" } },
      ]),
    ).toEqual({
      r1: { draftId: "d", changes: 2 },
      r2: { draftId: "d", changes: 2 },
    });
    // A question that a charted question is composed on.
    expect(run([{ path: "setInsightSort", args: { id: "q2" } }])).toEqual({
      r2: { draftId: "d", changes: 1 },
    });
    // A new chart from an existing question changes no report.
    expect(
      run([
        { path: "createVisualization", args: { id: "v9", insightId: "q1" } },
      ]),
    ).toEqual({});
  });
});
