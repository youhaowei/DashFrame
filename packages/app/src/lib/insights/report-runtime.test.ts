import { reportMeasureFormats } from "@dashframe/engine";
import { describe, expect, it } from "vite-plus/test";
import type { Field, Insight, VisualizationEncoding } from "@dashframe/types";
import {
  currentViewerRuntime,
  reportEncoding,
  reportPivotColor,
  reportPresentation,
  viewerChangedChart,
} from "./report-runtime";
const insight: Insight = {
  id: "report",
  name: "Dashboard",
  source: { sourceType: "dataTable", sourceId: "source" },
  selectedFields: ["date", "channel"],
  metrics: [
    {
      id: "orders",
      name: "Orders",
      sourceTable: "source",
      aggregation: "count",
    },
    { id: "rate", name: "Rate", sourceTable: "source", aggregation: "count" },
  ],
  reporting: {
    totals: true,
    pivotFields: ["channel"],
    dateGrains: { date: "month" },
  },
  createdAt: 0,
};
const fields: Field[] = [
  { id: "country", name: "Country", tableId: "source", type: "string" },
  { id: "product", name: "Product", tableId: "source", type: "string" },
];
describe("report runtime presentation", () => {
  it("keeps query dependencies but projects selected measures and dimensions without changing the saved report", () => {
    const before = JSON.stringify(insight);
    const result = reportPresentation(insight, {
      dimensions: ["date", "country"],
      measures: ["rate"],
    });
    expect(result.selectedFields).toEqual(["date", "country"]);
    expect(result.reporting?.measureIds).toEqual(["rate"]);
    expect(result.reporting?.pivotFields).toEqual([]);
    expect(result.metrics).toHaveLength(2);
    expect(JSON.stringify(insight)).toBe(before);
  });
  it("rebinds a removed breakdown and measure while retaining the monthly date axis", () => {
    const encoding: VisualizationEncoding = {
      x: "field:date",
      xType: "temporal",
      xTransform: {
        type: "date",
        transform: { kind: "temporal", aggregation: "month" },
      },
      color: "field:channel",
      y: "metric:orders",
    };
    const result = reportEncoding(
      encoding,
      insight,
      { dimensions: ["date", "country"], measures: ["rate"] },
      fields,
    );
    expect(result).toMatchObject({
      x: "field:date",
      color: "field:country",
      y: "metric:rate",
      xTransform: encoding.xTransform,
    });
    expect(encoding.color).toBe("field:channel");
  });
  it("tells a viewer's own field choice from a pivot the author saved", () => {
    const encoding: VisualizationEncoding = {
      x: "field:date",
      y: "metric:orders",
    };
    const changed = (dimensions: string[]) =>
      viewerChangedChart(encoding, insight, { dimensions }, fields, "barY");
    expect(changed(["date", "channel"])).toBe(false);
    expect(changed(["country", "channel"])).toBe(true);
  });
  it("rebinds removed dimensions one-to-one by their saved positions", () => {
    const result = reportEncoding(
      {
        x: "field:date",
        xType: "temporal",
        xTransform: {
          type: "date",
          transform: { kind: "temporal", aggregation: "month" },
        },
        color: "field:channel",
      },
      insight,
      { dimensions: ["country", "product"] },
      fields,
    );

    expect(result).toMatchObject({
      x: "field:country",
      xType: "nominal",
      xTransform: undefined,
      color: "field:product",
    });
  });
  it("preserves selected dimensions and clears a surplus removed channel", () => {
    const result = reportEncoding(
      {
        x: "field:date",
        xType: "temporal",
        color: "field:channel",
      },
      insight,
      { dimensions: ["channel"] },
      fields,
    );

    expect(result.x).toBeUndefined();
    expect(result.xType).toBeUndefined();
    expect(result.xTransform).toBeUndefined();
    expect(result.color).toBe("field:channel");
  });
  it("rebinds removed measures one-to-one and clears surplus channels", () => {
    const replacements = reportEncoding(
      {
        y: "metric:orders",
        size: "metric:rate",
      },
      insight,
      { measures: ["revenue", "profit"] },
      fields,
    );

    expect(replacements.y).toBe("metric:revenue");
    expect(replacements.size).toBe("metric:profit");

    const result = reportEncoding(
      {
        y: "metric:orders",
        size: "metric:rate",
      },
      insight,
      { measures: ["rate"] },
      fields,
    );

    expect(result.y).toBeUndefined();
    expect(result.size).toBe("metric:rate");
  });
});

it("preserves the selected measure's percent format when a viewer switches from orders to conversion", () => {
  const formatted: Insight = {
    ...insight,
    metrics: insight.metrics.map((metric) =>
      metric.id === "rate"
        ? { ...metric, format: { style: "percent", decimals: 1 } }
        : metric,
    ),
  };
  const runtime = { measures: ["rate"] };
  const presentation = reportPresentation(formatted, runtime);
  const encoding = reportEncoding(
    { y: "metric:orders" },
    formatted,
    runtime,
    fields,
  );
  expect(encoding.y).toBe("metric:rate");
  expect(reportMeasureFormats(presentation).metric_rate).toEqual({
    style: "percent",
    decimals: 1,
  });
  expect(reportMeasureFormats(presentation).metric_orders).toEqual({
    style: "number",
  });
});

describe("currentViewerRuntime", () => {
  const saved = {
    id: "report",
    name: "Dashboard",
    source: { sourceType: "dataTable", sourceId: "source" },
    selectedFields: ["region", "date"],
    metrics: [],
    runtimeControls: {
      dimensions: { allowedIds: ["date", "product"], maxSelected: 2 },
    },
    createdAt: 0,
  } as unknown as Insight;

  it("keeps a viewer's picks valid after the author adds a field", () => {
    // The viewer hid date while the report showed region and date.
    const runtime = { dimensions: ["region"] };
    const edited = {
      ...saved,
      selectedFields: ["region", "date", "country"],
    } as Insight;
    expect(currentViewerRuntime(edited, runtime)).toEqual({
      dimensions: ["region", "country"],
    });
  });

  it("falls back to the saved report when none of the picks remain", () => {
    const report = {
      ...saved,
      selectedFields: [],
      metrics: [
        { id: "b", name: "B", sourceTable: "source", aggregation: "count" },
      ],
      // The viewer picked metric a, which the author has since deleted.
      runtimeControls: { measures: { allowedIds: ["b"], maxSelected: 1 } },
    } as unknown as Insight;
    expect(currentViewerRuntime(report, { measures: ["a"] })).toEqual({});
  });

  it("keeps a viewer's picks within the cap after the author lowers it", () => {
    const optional = Array.from({ length: 16 }, (_, index) => `f${index}`);
    const report = {
      ...saved,
      selectedFields: ["fixed", ...optional],
      runtimeControls: {
        dimensions: { allowedIds: optional, maxSelected: 16 },
      },
    } as unknown as Insight;
    const runtime = { dimensions: ["fixed", ...optional] };
    // The author makes the fixed field a choice too, keeping the cap at 16.
    const widened = {
      ...report,
      runtimeControls: {
        dimensions: { allowedIds: ["fixed", ...optional], maxSelected: 16 },
      },
    } as unknown as Insight;
    expect(currentViewerRuntime(widened, runtime)?.dimensions).toHaveLength(16);
    // The author lowers the cap below what the viewer picked.
    const lowered = {
      ...report,
      runtimeControls: { dimensions: { allowedIds: optional, maxSelected: 2 } },
    } as unknown as Insight;
    expect(currentViewerRuntime(lowered, runtime)).toEqual({
      dimensions: ["fixed", "f0", "f1"],
    });
  });

  it("keeps a viewer's choice to hide every field while a metric shows", () => {
    const report = {
      ...saved,
      metrics: [
        { id: "a", name: "A", sourceTable: "source", aggregation: "count" },
      ],
      runtimeControls: {
        dimensions: { allowedIds: ["region", "date"], maxSelected: 2 },
      },
    } as unknown as Insight;
    expect(currentViewerRuntime(report, { dimensions: [] })).toEqual({
      dimensions: [],
    });
    // The author has since removed the metric, so nothing would be left.
    const withoutMetrics = { ...report, metrics: [] } as Insight;
    expect(currentViewerRuntime(withoutMetrics, { dimensions: [] })).toEqual(
      {},
    );
  });

  it("drops picks that are no longer viewer choices", () => {
    const runtime = { dimensions: ["region", "date", "product"] };
    const narrowed = {
      ...saved,
      runtimeControls: {
        dimensions: { allowedIds: ["date"], maxSelected: 1 },
      },
    } as unknown as Insight;
    expect(currentViewerRuntime(narrowed, runtime)).toEqual({
      dimensions: ["region", "date"],
    });
    const closed = { ...saved, runtimeControls: undefined } as Insight;
    expect(currentViewerRuntime(closed, runtime)).toEqual({});
  });
});

describe("reportEncoding with fixed selections", () => {
  it("swaps a viewer choice without handing its channel to a fixed field", () => {
    const report = {
      id: "report",
      name: "Dashboard",
      source: { sourceType: "dataTable", sourceId: "source" },
      selectedFields: ["date", "channel"],
      metrics: [],
      runtimeControls: {
        dimensions: { allowedIds: ["channel", "country"], maxSelected: 1 },
      },
      createdAt: 0,
    } as unknown as Insight;
    const fields = [
      { id: "date", name: "Date", type: "date", tableId: "source" },
      { id: "channel", name: "Channel", type: "string", tableId: "source" },
      { id: "country", name: "Country", type: "string", tableId: "source" },
    ] as Field[];
    // Date is fixed and not encoded; the viewer swaps Channel for Country.
    expect(
      reportEncoding(
        { color: "field:channel" },
        report,
        { dimensions: ["date", "country"] },
        fields,
      ),
    ).toEqual({ color: "field:country" });
  });

  it("keeps a viewer's picks valid after the author fixes a hidden choice", () => {
    const report = {
      id: "report",
      name: "Dashboard",
      source: { sourceType: "dataTable", sourceId: "source" },
      selectedFields: ["date", "channel"],
      metrics: [],
      // Channel stopped being a viewer choice after the viewer hid it.
      runtimeControls: {
        dimensions: { allowedIds: ["date"], maxSelected: 1 },
      },
      createdAt: 0,
    } as unknown as Insight;
    expect(currentViewerRuntime(report, { dimensions: ["date"] })).toEqual({
      dimensions: ["date", "channel"],
    });
  });
});

describe("reportEncoding with a field the viewer added", () => {
  const report = {
    id: "report",
    name: "Dashboard",
    source: { sourceType: "dataTable", sourceId: "source" },
    selectedFields: ["date", "channel"],
    metrics: [
      {
        id: "orders",
        name: "Orders",
        sourceTable: "source",
        aggregation: "count",
      },
    ],
    // Date always shows; Country and Product are offered to viewers only.
    runtimeControls: {
      dimensions: {
        allowedIds: ["channel", "country", "product"],
        maxSelected: 3,
      },
    },
    createdAt: 0,
  } as unknown as Insight;
  const chart: VisualizationEncoding = {
    x: "field:date",
    xType: "temporal",
    y: "metric:orders",
  };

  it("colors the chart by a viewer-only field picked with no other change", () => {
    expect(
      reportEncoding(
        chart,
        report,
        { dimensions: ["date", "channel", "country"] },
        fields,
      ),
    ).toEqual({ ...chart, color: "field:country" });
    // The saved selection alone leaves the chart as the author drew it.
    expect(
      reportEncoding(chart, report, { dimensions: ["date", "channel"] }, fields)
        .color,
    ).toBeUndefined();
  });

  it("takes the color of another viewer choice, and the newest pick wins", () => {
    const colored = { ...chart, color: "field:channel" };
    expect(
      reportEncoding(
        colored,
        report,
        { dimensions: ["date", "channel", "country"] },
        fields,
      ).color,
    ).toBe("field:country");
    expect(
      reportEncoding(
        colored,
        report,
        { dimensions: ["date", "channel", "country", "product"] },
        fields,
      ).color,
    ).toBe("field:product");
  });

  it("keeps a color the author fixed", () => {
    const runtime = { dimensions: ["date", "channel", "country"] };
    expect(
      reportEncoding({ ...chart, color: "field:date" }, report, runtime, fields)
        .color,
    ).toBe("field:date");
    expect(
      reportEncoding(
        { ...chart, color: "metric:orders" },
        report,
        runtime,
        fields,
      ).color,
    ).toBe("metric:orders");
  });

  it("leaves color alone when the added field replaced a removed axis", () => {
    expect(
      reportEncoding(
        { x: "field:channel", xType: "nominal", y: "metric:orders" },
        report,
        { dimensions: ["date", "country"] },
        fields,
      ),
    ).toEqual({
      x: "field:country",
      xType: "nominal",
      xTransform: undefined,
      y: "metric:orders",
    });
  });

  it("gives a removed size field its replacement before coloring", () => {
    const dots: VisualizationEncoding = {
      x: "metric:orders",
      y: "metric:orders",
      size: "field:channel",
    };
    expect(
      reportEncoding(dots, report, { dimensions: ["date", "country"] }, fields),
    ).toEqual({ ...dots, size: "field:country" });
  });

  it("colors by a second added field once size has its replacement", () => {
    const dots: VisualizationEncoding = {
      x: "metric:orders",
      y: "metric:orders",
      size: "field:channel",
    };
    expect(
      reportEncoding(
        dots,
        report,
        { dimensions: ["date", "country", "product"] },
        fields,
      ),
    ).toEqual({ ...dots, size: "field:country", color: "field:product" });
  });

  it("ignores a size left over from a scatter on a chart that draws none", () => {
    const bars: VisualizationEncoding = { ...chart, size: "field:channel" };
    const runtime = { dimensions: ["date", "country"] };
    expect(reportEncoding(bars, report, runtime, fields, "barY")).toEqual({
      ...bars,
      color: "field:country",
    });
    expect(reportEncoding(bars, report, runtime, fields, "dot")).toEqual({
      ...bars,
      size: "field:country",
    });
  });

  it.each(["hexbin", "heatmap", "raster"] as const)(
    "leaves a %s chart alone, since its fill is computed",
    (chartType) => {
      const runtime = { dimensions: ["date", "channel", "country"] };
      expect(reportEncoding(chart, report, runtime, fields, chartType)).toEqual(
        chart,
      );
      expect(reportEncoding(chart, report, runtime, fields, "barY").color).toBe(
        "field:country",
      );
    },
  );

  it("colors by the added field ahead of a pivot", () => {
    const pivoted = {
      ...report,
      reporting: { pivotFields: ["channel"] },
    } as Insight;
    expect(reportEncoding(chart, pivoted, undefined, fields).color).toBe(
      "field:channel",
    );
    expect(
      reportEncoding(
        chart,
        pivoted,
        { dimensions: ["date", "channel", "country"] },
        fields,
      ).color,
    ).toBe("field:country");
  });
});

describe("reportEncoding with a pivot", () => {
  it("splits the chart by the pivot when color is free", () => {
    expect(
      reportEncoding(
        { x: "field:date", y: "metric:orders" },
        insight,
        undefined,
        fields,
      ),
    ).toEqual({ x: "field:date", y: "metric:orders", color: "field:channel" });
  });

  it("colors by a pivot left on size once the chart stops being a scatter", () => {
    const saved: VisualizationEncoding = {
      x: "field:date",
      y: "metric:orders",
      size: "field:channel",
    };
    // A scatter draws the pivot as point size, so it needs no color.
    expect(
      reportEncoding(saved, insight, undefined, fields, "dot").color,
    ).toBeUndefined();
    // No other chart type draws size, so the pivot would not show at all.
    for (const chartType of ["barY", "barX", "line", "areaY"] as const) {
      expect(
        reportEncoding(saved, insight, undefined, fields, chartType),
      ).toEqual({ ...saved, color: "field:channel" });
    }
  });

  it("leaves color free on a chart that fills by its own density", () => {
    for (const chartType of ["hexbin", "heatmap", "raster"] as const) {
      expect(
        reportEncoding(
          { x: "field:date", y: "metric:orders" },
          insight,
          undefined,
          fields,
          chartType,
        ),
      ).toEqual({ x: "field:date", y: "metric:orders" });
      expect(
        reportPivotColor(
          { x: "field:date", y: "metric:orders" },
          insight,
          undefined,
          fields,
          chartType,
        ),
      ).toBeUndefined();
    }
  });

  it("keeps a chosen color and a pivot already on an axis", () => {
    expect(
      reportEncoding(
        { x: "field:date", y: "metric:orders", color: "field:date" },
        insight,
        undefined,
        fields,
      ).color,
    ).toBe("field:date");
    expect(
      reportEncoding(
        { x: "field:channel", y: "metric:orders" },
        insight,
        undefined,
        fields,
      ).color,
    ).toBeUndefined();
  });

  it("colors by the pivot the table nests first", () => {
    const twoPivots = {
      ...insight,
      selectedFields: ["date", "region", "channel"],
      reporting: { pivotFields: ["channel", "region"] },
    } as Insight;
    expect(
      reportEncoding(
        { x: "field:date", y: "metric:orders" },
        twoPivots,
        undefined,
        fields,
      ).color,
    ).toBe("field:region");
  });

  it("ignores a pivot the viewer's run leaves out", () => {
    expect(
      reportEncoding(
        { x: "field:date", y: "metric:orders" },
        insight,
        { dimensions: ["date"] },
        fields,
      ).color,
    ).toBeUndefined();
  });
});
