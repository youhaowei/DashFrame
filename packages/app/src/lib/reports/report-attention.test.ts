import { describe, expect, it } from "vite-plus/test";
import { pendingDraftsByReport } from "./report-attention";

describe("pendingDraftsByReport", () => {
  it("finds the reports a draft would change, counting its commands", () => {
    const pending = pendingDraftsByReport(new Set(["r1", "r2", "r3"]), [
      {
        draftId: "d1",
        commands: [
          { path: "renameNode", args: { id: "r1", name: "Q4" } },
          {
            path: "addDashboardItemCmd",
            args: { dashboardId: "r1", item: { id: "item-1" } },
          },
          // A chart's own edit names the chart, not a report.
          { path: "setChartType", args: { id: "chart-1" } },
        ],
      },
      {
        draftId: "d2",
        commands: [
          { path: "removeDashboardItemCmd", args: { dashboardId: "r2" } },
          // A later draft on an already-claimed report does not take it over.
          { path: "renameNode", args: { id: "r1", name: "Other" } },
          { path: "deleteNode", args: { id: "unknown" } },
          { path: "redacted", args: null },
        ],
      },
    ]);

    expect(Object.fromEntries(pending)).toEqual({
      r1: { draftId: "d1", changes: 2 },
      r2: { draftId: "d2", changes: 1 },
    });
  });
});
