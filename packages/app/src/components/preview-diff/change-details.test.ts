/**
 * Tests for the change-detail rows the drafts review surface shows for a
 * preview-diff direct node.
 */

import type { PreviewDirectNode } from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";
import { getChangeDetails } from "./change-details";

function insightNode(
  nodeId: string,
  change: PreviewDirectNode["change"],
): PreviewDirectNode {
  return {
    nodeId: nodeId as PreviewDirectNode["nodeId"],
    kind: "insight",
    name: `Insight ${nodeId}`,
    change,
    intent: [],
    before: change === "create" ? null : { baseTableId: "t1" },
    proposedDefinition: { baseTableId: "t1" },
  };
}

function dataTableNode(nodeId: string): PreviewDirectNode {
  return {
    nodeId: nodeId as PreviewDirectNode["nodeId"],
    kind: "dataTable",
    name: `Table ${nodeId}`,
    change: "update",
    intent: [],
    before: { name: "old" },
    proposedDefinition: { name: "new" },
  };
}

/** The rows as the drafts surface prints them: `key: note`. */
function detailRows(node: PreviewDirectNode): string[] {
  return getChangeDetails(node).map(({ key, note }) => `${key}: ${note}`);
}

describe("getChangeDetails", () => {
  it("describes the actual field change from the node's before slice", () => {
    const node: PreviewDirectNode = {
      ...dataTableNode("dt-field"),
      before: {
        fields: [
          {
            id: "3c4708a7-a85d-457e-b69d-3226b0a1cfd5",
            name: "revenue",
          },
        ],
      },
      proposedDefinition: {
        nodeId: "dt-field",
        fieldId: "3c4708a7-a85d-457e-b69d-3226b0a1cfd5",
        updates: { name: "Revenue (USD)" },
      },
    };

    const rows = detailRows(node);

    expect(rows).toContain("name: revenue → Revenue (USD)");
  });

  it("describes a merged nested update once without fabricating target changes", () => {
    const node: PreviewDirectNode = {
      ...dataTableNode("dt-merged-nested-update"),
      before: {
        fields: [
          {
            id: "3c4708a7-a85d-457e-b69d-3226b0a1cfd5",
            name: "revenue",
          },
        ],
        metrics: [
          {
            id: "fdd13f3e-b880-4524-a829-6515aeb7ccc7",
            name: "Revenue",
          },
        ],
      },
      proposedDefinition: {
        nodeId: "dt-merged-nested-update",
        fieldId: "3c4708a7-a85d-457e-b69d-3226b0a1cfd5",
        metricId: "fdd13f3e-b880-4524-a829-6515aeb7ccc7",
        updates: { name: "Total revenue", format: "currency" },
      },
    };

    const rows = detailRows(node);

    expect(rows).toContain(
      "one of: field revenue, metric Revenue — name: — → Total revenue",
    );
    expect(rows).toContain(
      "one of: field revenue, metric Revenue — format: — → currency",
    );
    expect(rows).not.toContain("name: revenue → Total revenue");
    expect(rows).not.toContain("name: Revenue → Total revenue");
  });

  it("describes a resolved join update from its positional index", () => {
    const node: PreviewDirectNode = {
      ...insightNode("join-update", "update"),
      before: { joins: [{ name: "Orders users", type: "inner" }] },
      proposedDefinition: { joinIndex: 0, updates: { type: "left" } },
    };

    const rows = detailRows(node);

    expect(rows).toContain("type: inner → left");
  });

  it("keeps unresolvable merged targets in the ambiguous label", () => {
    const fieldId = "3c4708a7-a85d-457e-b69d-3226b0a1cfd5";
    const node: PreviewDirectNode = {
      ...dataTableNode("partially-resolved-merged-update"),
      before: { fields: [{ id: fieldId }] },
      proposedDefinition: {
        nodeId: "partially-resolved-merged-update",
        fieldId,
        joinIndex: 0,
        updates: { name: "Renamed field" },
      },
    };

    const rows = detailRows(node);

    expect(rows).toContain(
      "one of: field 3c4708a7…, join #0 — name: — → Renamed field",
    );
    expect(rows).not.toContain("name: — → Renamed field");
  });

  it("does not describe a fallback row for a resolved no-op nested update", () => {
    const node: PreviewDirectNode = {
      ...dataTableNode("unchanged-field"),
      before: { fields: [{ id: "f1", name: "revenue" }] },
      proposedDefinition: {
        nodeId: "unchanged-field",
        fieldId: "f1",
        updates: { name: "revenue" },
      },
    };

    const rows = detailRows(node);

    expect(rows.some((row) => /name:/.test(row))).toBe(false);
  });

  it("expands dashboard item updates into per-key detail rows", () => {
    const node: PreviewDirectNode = {
      ...dataTableNode("dashboard-item"),
      before: {
        layout: [
          {
            id: "item-1",
            type: "markdown",
            x: 1,
            y: 2,
            width: 3,
            height: 2,
          },
        ],
      },
      proposedDefinition: {
        nodeId: "dashboard-item",
        itemId: "item-1",
        updates: { width: 4, height: 2 },
      },
    };

    const rows = detailRows(node);

    expect(rows).toContain("width: 3 → 4");
    expect(rows).not.toContain("height: 2 → 2");
    expect(rows.some((row) => /updates:/.test(row))).toBe(false);
  });

  it("describes list changes item by item instead of as whole JSON blobs", () => {
    const tile = (id: string, x: number) => ({
      id,
      type: "visualization",
      visualizationId: `${id}-viz-0000-0000`,
      x,
      y: 0,
      width: 6,
      height: 4,
    });
    const metric = (id: string, name: string, columnName: string) => ({
      id,
      name,
      aggregation: "sum",
      columnName,
    });
    const dashboard: PreviewDirectNode = {
      ...dataTableNode("dash"),
      kind: "dashboard",
      before: { items: [tile("kept0000", 0), tile("gone0000", 6)] },
      proposedDefinition: {
        items: [tile("kept0000", 0), tile("new00000", 6)],
      },
    };
    const insight: PreviewDirectNode = {
      ...insightNode("ins", "update"),
      before: { metrics: [metric("m1", "Total revenue", "revenue")] },
      proposedDefinition: {
        metrics: [
          metric("m1", "Highest order revenue", "revenue"),
          metric("m2", "Order count", "order_id"),
        ],
      },
    };
    const reordered: PreviewDirectNode = {
      ...insightNode("ins-order", "update"),
      before: { metrics: [metric("a", "A", "x"), metric("b", "B", "y")] },
      proposedDefinition: {
        metrics: [metric("b", "B", "y"), metric("a", "A", "x")],
      },
    };

    expect(detailRows(dashboard)).toEqual([
      "item added: Added a chart",
      "item removed: Removed a chart",
    ]);
    // The tile's place and an unresolved chart's id stay as secondary detail.
    expect(
      getChangeDetails(dashboard).map(({ label, meta }) => [label, meta]),
    ).toEqual([
      ["Tile added", "Position (6, 0) · 6×4 · Chart new00000…"],
      ["Tile removed", "Position (6, 0) · 6×4 · Chart gone0000…"],
    ]);
    // With the chart's name known, the tile reads as that chart.
    const named = getChangeDetails(dashboard, {
      visualization: (id) =>
        id === "new00000-viz-0000-0000" ? "Customers by plan" : undefined,
    });
    expect(named[0]).toMatchObject({
      note: "Added chart “Customers by plan”",
      meta: "Position (6, 0) · 6×4",
    });
    expect(detailRows(insight)).toEqual([
      "metric “Total revenue” · name: Total revenue → Highest order revenue",
      "metric added: Added “Order count”, sum of order_id",
    ]);
    // Only the order moved: the whole list is still shown, not hidden.
    expect(detailRows(reordered)).toHaveLength(1);
    expect(detailRows(reordered)[0]).toMatch(/^metrics: /);
  });

  it("previews a text block's content when it is added or removed", () => {
    const text = (id: string, content: string) => ({
      id,
      type: "markdown",
      content,
      x: 0,
      y: 8,
      width: 6,
      height: 3,
    });
    const dashboard: PreviewDirectNode = {
      ...dataTableNode("dash-text"),
      kind: "dashboard",
      before: { items: [text("old", "-5% revenue in north")] },
      proposedDefinition: {
        items: [
          text(
            "new",
            "## Weekly summary\n\nRevenue grew in every region except the north",
          ),
        ],
      },
    };

    expect(detailRows(dashboard)).toEqual([
      "item added: Added note “Weekly summary Revenue grew in every reg…”",
      "item removed: Removed note “-5% revenue in north”",
    ]);
  });

  it("keeps a reorder visible next to item edits, and shows lists with repeated ids whole", () => {
    const metric = (id: string, name: string) => ({
      id,
      name,
      aggregation: "sum",
      columnName: "x",
    });
    const movedAndAdded: PreviewDirectNode = {
      ...insightNode("ins-moved", "update"),
      before: { metrics: [metric("a", "A"), metric("b", "B")] },
      proposedDefinition: {
        metrics: [metric("b", "B"), metric("a", "A"), metric("c", "C")],
      },
    };
    const duplicated: PreviewDirectNode = {
      ...insightNode("ins-dup", "update"),
      before: { metrics: [metric("a", "A")] },
      proposedDefinition: { metrics: [metric("a", "A"), metric("a", "A2")] },
    };

    expect(detailRows(movedAndAdded)).toEqual([
      "metric added: Added “C”, sum of x",
      "metric order: Order changed: “A”, “B” → “B”, “A”",
    ]);
    const rows = detailRows(duplicated);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/^metrics: /);
    expect(rows[0]).toContain("A2");
  });

  it("preserves filter predicates instead of collapsing filters to bare ids", () => {
    const addedFilter: PreviewDirectNode = {
      ...insightNode("ins-filter", "update"),
      before: { filters: [] },
      proposedDefinition: {
        filters: [
          {
            id: "11111111-1111-1111-1111-111111111111",
            fieldId: "channel",
            operator: "equals",
            value: "Organic",
          },
        ],
      },
    };

    const rows = detailRows(addedFilter);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("channel");
    expect(rows[0]).toContain("equals");
    expect(rows[0]).toContain("Organic");
  });

  it("names fields, metrics and filters instead of printing ids or JSON", () => {
    const product = "34ad9fa6-a229-46ff-8c9b-ed50003507b6";
    const channel = "dae62605-7dca-44a8-a0f8-fcaae107f1d9";
    const revenue = "2f903f6d-20c8-41d8-8b2f-29625fba60c3";
    const names = {
      field: (id: string) =>
        ({ [product]: "Product", [channel]: "Channel" })[id],
      metric: (id: string) => (id === revenue ? "Total MRR" : undefined),
      column: (column: string) =>
        column === "project_id" ? "Product" : undefined,
    };
    const read = (node: PreviewDirectNode) =>
      getChangeDetails(node, names).map(({ label, note }) => [label, note]);

    expect(
      read({
        ...insightNode("ins", "update"),
        before: {
          selectedFields: [product],
          filters: [
            {
              id: product,
              field: "project_id",
              operator: "ne",
              value: { kind: "value", v: "proj-004" },
            },
          ],
          sorts: [],
          reporting: { dateGrains: { [channel]: "month" } },
        },
        proposedDefinition: {
          selectedFields: [
            `${channel}_j1`,
            "11111111-1111-4111-8111-111111111111",
          ],
          filters: [
            { field: "mrr", operator: "between", value: { low: 1, high: 9 } },
            { field: "channel", operator: "in", value: ["direct", "beta"] },
          ],
          sorts: [
            {
              field: `metric_${revenue.replaceAll("-", "_")}`,
              direction: "desc",
            },
          ],
          reporting: { dateGrains: { [`${channel}_j1`]: "week" } },
        },
      }),
    ).toEqual([
      [
        "Filters",
        "Product is not proj-004 → mrr is between 1 and 9; channel is one of direct, beta",
      ],
      ["Selected fields", "Product → Channel, an unnamed field"],
      ["Sort", "None → Total MRR, descending"],
      ["Date grouping", "Channel month → Channel week"],
    ]);
    // Only the axis that moved is a row; the one that stayed is not repeated.
    expect(
      read({
        ...insightNode("viz", "update"),
        kind: "visualization",
        before: { encoding: { x: `field:${product}`, y: `metric:${revenue}` } },
        proposedDefinition: {
          encoding: { x: `field:${channel}`, y: `metric:${revenue}` },
        },
      }),
    ).toEqual([["X axis", "Product → Channel"]]);
  });

  it("shows formula expressions for added calculated metrics", () => {
    const calculated: PreviewDirectNode = {
      ...insightNode("ins-calc", "update"),
      before: { metrics: [] },
      proposedDefinition: {
        metrics: [
          {
            id: "calc-1",
            name: "AOV",
            aggregation: "sum",
            columnName: "revenue",
            expression: {
              kind: "binary",
              operator: "divide",
              left: {
                kind: "binary",
                operator: "add",
                left: {
                  kind: "measure",
                  measureId: "11111111-1111-1111-1111-111111111111",
                },
                right: {
                  kind: "measure",
                  measureId: "22222222-2222-2222-2222-222222222222",
                },
              },
              right: { kind: "constant", value: 100 },
            },
          },
        ],
      },
    };

    expect(detailRows(calculated)).toEqual([
      "metric added: Added “AOV”, formula: (11111111… + 22222222…) / 100",
    ]);
  });

  it("redacts secret references in detail rows", () => {
    const oldSecretRef = "secret:3c4708a7-a85d-457e-b69d-3226b0a1cfd5";
    const newSecretRef = "secret:fdd13f3e-b880-4524-a829-6515aeb7ccc7";
    const node: PreviewDirectNode = {
      ...dataTableNode("secret-config"),
      before: { apiKey: oldSecretRef },
      proposedDefinition: { apiKey: newSecretRef },
    };

    const rows = detailRows(node);

    expect(rows).toContain("apiKey: •••••• → ••••••");
    expect(rows.join("\n")).not.toContain(oldSecretRef);
    expect(rows.join("\n")).not.toContain(newSecretRef);
  });

  it("expands an unresolvable field update into per-key detail rows", () => {
    const node: PreviewDirectNode = {
      ...dataTableNode("missing-field"),
      before: { fields: [] },
      proposedDefinition: {
        nodeId: "missing-field",
        fieldId: "missing-field-id",
        updates: { name: "Renamed field" },
      },
    };

    const rows = detailRows(node);

    expect(rows).toContain("name: — → Renamed field");
    expect(rows.some((row) => /updates:/.test(row))).toBe(false);
  });

  it("compares source objects using their stored source shape", () => {
    const node: PreviewDirectNode = {
      ...insightNode("source", "update"),
      before: {
        definition: {
          source: { sourceType: "dataTable", sourceId: "table-1" },
          baseTableId: "table-1",
        },
      },
      proposedDefinition: {
        source: { sourceType: "dataTable", sourceId: "table-1" },
      },
    };

    const rows = detailRows(node);

    expect(rows.some((row) => /source:/.test(row))).toBe(false);
  });

  it("normalizes chart operands to their stored visualization shape", () => {
    const node: PreviewDirectNode = {
      ...dataTableNode("chart-type"),
      before: { chartType: "barY", options: { spec: { mark: "bar" } } },
      proposedDefinition: {
        visualizationType: "line",
        spec: { mark: "line" },
      },
    };

    const rows = detailRows(node);

    expect(rows).toContain("chartType: Bar → Line");
    expect(getChangeDetails(node).map((detail) => detail.label)).toEqual([
      "Chart type",
      "Chart settings",
    ]);
    // A chart type set where none was stored names only the new type.
    expect(
      detailRows({
        ...node,
        before: {},
        proposedDefinition: { visualizationType: "barX" },
      }),
    ).toEqual(["chartType: Set to Horizontal bar"]);
    expect(rows).toContain("spec: Mark bar → Mark line");
  });

  it("describes changed source objects without comparing them to baseTableId", () => {
    const node: PreviewDirectNode = {
      ...insightNode("changed-source", "update"),
      before: {
        definition: {
          source: { sourceType: "dataTable", sourceId: "table-1" },
          baseTableId: "table-1",
        },
      },
      proposedDefinition: {
        source: { sourceType: "dataTable", sourceId: "table-2" },
      },
    };

    const rows = detailRows(node);

    expect(rows).toContain("source: another table → another table");
  });

  it("does not describe a change for objects with reordered keys", () => {
    const node: PreviewDirectNode = {
      ...insightNode("same-filter", "update"),
      before: {
        definition: { filters: [{ field: "region", op: "eq" }] },
      },
      proposedDefinition: {
        filters: [{ op: "eq", field: "region" }],
      },
    };

    const rows = detailRows(node);

    expect(rows.some((row) => /filters:/.test(row))).toBe(false);
  });

  it("says what a new insight leaves out before anything else", () => {
    const region = "34ad9fa6-a229-46ff-8c9b-ed50003507b6";
    const sales = "2f903f6d-20c8-41d8-8b2f-29625fba60c3";
    const names = {
      field: (id: string) => (id === region ? "Region" : undefined),
      metric: (id: string) => (id === sales ? "Sales" : undefined),
      column: (column: string) => (column === "status" ? "Status" : undefined),
    };
    const long = "x".repeat(200);
    const rows = getChangeDetails(
      {
        ...insightNode("new-insight", "create"),
        proposedDefinition: {
          name: "Sales by region",
          selectedFields: [region],
          metrics: [
            {
              id: sales,
              name: "Sales",
              aggregation: "sum",
              columnName: "amount",
              filters: [{ field: "status", operator: "eq", value: "paid" }],
            },
          ],
          filters: [
            { field: "note", operator: "ne", value: long },
            { field: "status", operator: "ne", value: "refunded" },
          ],
          sorts: [],
          reporting: {
            topN: {
              fieldId: region,
              measureId: sales,
              count: 5,
              direction: "desc",
            },
            dateRange: {
              fieldId: region,
              range: { type: "last_complete_days", count: 7 },
            },
          },
        },
      },
      names,
    ).map(({ label, note }) => [label, note]);

    expect(rows).toEqual([
      ["Filters", expect.stringMatching(/…; Status is not refunded$/)],
      ["Top groups", "Highest 5 of Region by Sales"],
      ["Period", "Region: last 7 complete days"],
      ["Selected fields", "Region"],
      ["Metrics", "“Sales”, sum of amount, only where Status equals paid"],
    ]);
  });
});
