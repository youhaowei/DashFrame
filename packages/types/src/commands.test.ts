import { describe, expect, it } from "vite-plus/test";

import {
  buildInsightUpdateCommands,
  buildMetricDiffCommands,
  cmd,
} from "./commands";
import type { Insight } from "./insights";
import type { InsightMetric } from "./metric";
import type { UUID } from "./uuid";

const id = "11111111-1111-4111-8111-111111111111" as UUID;
const midA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" as UUID;
const midB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" as UUID;
const midC = "dddddddd-dddd-4ddd-8ddd-dddddddddddd" as UUID;
const tableId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc" as UUID;

function metric(mid: UUID, name: string): InsightMetric {
  return {
    id: mid,
    name,
    sourceTable: tableId,
    aggregation: "sum",
    columnName: "amount",
  };
}

const baseInsight: Pick<
  Insight,
  | "source"
  | "selectedFields"
  | "metrics"
  | "filters"
  | "sorts"
  | "joins"
  | "runtimeControls"
> = {
  source: { sourceType: "dataTable", sourceId: tableId },
  selectedFields: [],
  metrics: [],
  filters: [],
  sorts: [],
  joins: [],
};

describe("buildMetricDiffCommands", () => {
  it("atomically replaces metrics when an edit clears a field", () => {
    // sum(amount) -> count(*): `columnName` is cleared. A merge cannot express
    // that (undefined does not survive JSON), so the list is replaced.
    const prev = metric(midA, "Sum");
    const next: InsightMetric = {
      ...prev,
      name: "Row Count",
      aggregation: "count",
      columnName: undefined,
    };
    const commands = buildMetricDiffCommands(id, [prev], [next]);
    expect(commands).toEqual([
      cmd("SetInsightMetrics", { id, metrics: [next] }),
    ]);
  });

  it("atomically replaces metrics when order changes", () => {
    const a = metric(midA, "A");
    const b = metric(midB, "B");
    const commands = buildMetricDiffCommands(id, [a, b], [b, a]);
    expect(commands).toEqual([
      cmd("SetInsightMetrics", { id, metrics: [b, a] }),
    ]);
  });
});

describe("buildInsightUpdateCommands", () => {
  it("decomposes multi-slice updates into one command list", () => {
    const commands = buildInsightUpdateCommands(id, baseInsight, {
      name: "Renamed",
      selectedFields: [midA],
      sorts: [{ field: "amount", direction: "desc" }],
      runtimeControls: { limit: { min: 1, max: 100 } },
      metrics: [metric(midA, "Sum")],
    });
    expect(commands.map((c) => c.path)).toEqual([
      "renameNode",
      "selectFields",
      "addMetric",
      "setInsightSort",
      "setInsightRuntimeControls",
    ]);
  });

  it("adds metrics before reporting selects or ranks them, then applies sorts", () => {
    const addedMetric = metric(midA, "Sum");
    const commands = buildInsightUpdateCommands(id, baseInsight, {
      metrics: [addedMetric],
      reporting: {
        measureIds: [addedMetric.id],
        topN: {
          fieldId: midB,
          measureId: addedMetric.id,
          count: 5,
          direction: "desc",
        },
      },
      sorts: [
        { field: `metric_${midA.replaceAll("-", "_")}`, direction: "desc" },
      ],
    });

    expect(commands.map((command) => command.path)).toEqual([
      "addMetric",
      "setInsightReporting",
      "setInsightSort",
    ]);
  });

  it("builds an atomic source transition through an empty valid definition", () => {
    const priorMetric = metric(midA, "Prior");
    const nextMetric = metric(midB, "Next");
    const priorCalculated: InsightMetric = {
      ...metric(midC, "Prior ratio"),
      expression: { kind: "measure", measureId: priorMetric.id },
    };
    const nextCalculated: InsightMetric = {
      ...metric(midC, "Next ratio"),
      expression: { kind: "measure", measureId: nextMetric.id },
    };
    const current = {
      ...baseInsight,
      selectedFields: [midA],
      metrics: [priorMetric, priorCalculated],
      filters: [{ field: "amount", operator: "eq" as const, value: 1 }],
      sorts: [{ field: "amount", direction: "asc" as const }],
      runtimeControls: { limit: { min: 1, max: 10 } },
    };
    const commands = buildInsightUpdateCommands(id, current, {
      source: { sourceType: "dataTable", sourceId: midB },
      selectedFields: [midB],
      metrics: [nextCalculated, nextMetric],
    });

    expect(commands.map((command) => command.path)).toEqual([
      "setInsightFilter",
      "setInsightSort",
      "setInsightRuntimeControls",
      "setInsightMetrics",
      "selectFields",
      "setInsightSource",
      "selectFields",
      "setInsightMetrics",
      "setInsightFilter",
      "setInsightSort",
      "setInsightRuntimeControls",
    ]);
    expect(commands[3]).toEqual(cmd("SetInsightMetrics", { id, metrics: [] }));
    expect(commands[4]).toEqual(cmd("SelectFields", { id, fieldIds: [] }));
    expect(commands[6]).toEqual(cmd("SelectFields", { id, fieldIds: [midB] }));
    expect(commands[7]).toEqual(
      cmd("SetInsightMetrics", {
        id,
        metrics: [nextCalculated, nextMetric],
      }),
    );
  });
});
