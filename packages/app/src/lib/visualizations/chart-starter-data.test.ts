/**
 * The aggregate behind a suggested-chart card.
 *
 * - It asks the host for the suggestion's metric grouped by its field, with a
 *   presentation, so the host reads published data instead of the source.
 * - A sorted bar reads its largest groups first; a line reads every date, a
 *   page at a time, in date order.
 * - The card drops itself when the table has more groups than its rule allows
 *   (the rules only saw a sample), and a failed query is retried on the next
 *   mount rather than cached.
 */
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { requestHost, queryDataFrame, removeDataFrame } = vi.hoisted(() => ({
  requestHost: vi.fn(),
  queryDataFrame: vi.fn(),
  removeDataFrame: vi.fn(),
}));
vi.mock("@/data/host", () => ({ requestHost }));
vi.mock("@/lib/data-access/data-frames", () => ({
  queryDataFrame,
  removeDataFrame,
}));

import type { Field, Insight, InsightMetric, UUID } from "@dashframe/types";
import { metricIdToColumnAlias } from "@dashframe/engine";
import type { ChartStarterSuggestion } from "./chart-starter";
import {
  fetchChartStarterAggregate,
  useChartStarterPoints,
} from "./chart-starter-data";

const TABLE_ID = "30000000-0000-4000-8000-000000000000" as UUID;
const field = (id: string, name: string, type: Field["type"]): Field => ({
  id: id as UUID,
  name,
  columnName: name,
  tableId: TABLE_ID,
  type,
});
const REGION = field(
  "30000000-0000-4000-8000-000000000001",
  "Region",
  "string",
);
const DAY = field("30000000-0000-4000-8000-000000000002", "Day", "date");
const SALES = field("30000000-0000-4000-8000-000000000003", "Sales", "number");

const INSIGHT = {
  source: { sourceType: "dataTable", sourceId: TABLE_ID },
  filters: [],
  joins: [],
} as unknown as Pick<Insight, "source" | "filters" | "joins" | "reporting">;

const GROUP_COLUMN = "field_30000000_0000_4000_8000_000000000001";
const METRIC_COLUMN = "metric_value";

function hostReturns(groupColumn = GROUP_COLUMN) {
  requestHost.mockResolvedValue({
    status: "ready",
    dataFrameId: "frame-1",
    schema: [
      { id: groupColumn, name: "group", type: "string" },
      { id: METRIC_COLUMN, name: "value", type: "number" },
    ],
  });
}

function page(rows: [unknown, number][], totalCount = rows.length) {
  return {
    status: "ready",
    schema: [],
    totalCount,
    page: { offset: 0, limit: rows.length, returned: rows.length },
    rows: rows.map(([group, value]) => ({
      [GROUP_COLUMN]: group,
      [METRIC_COLUMN]: value,
    })),
  };
}

const sortedBar: ChartStarterSuggestion = {
  key: "sum-sorted:region:sales",
  rule: "sum-sorted",
  chartType: "barX",
  group: REGION,
  aggregation: "sum",
  measure: SALES,
  sortByValue: true,
};
const countBar: ChartStarterSuggestion = {
  key: "count-by-category:region",
  rule: "count-by-category",
  chartType: "barY",
  group: REGION,
  aggregation: "count",
  sortByValue: false,
};
const line: ChartStarterSuggestion = {
  key: "line-over-time:day:sales",
  rule: "line-over-time",
  chartType: "line",
  group: DAY,
  aggregation: "sum",
  measure: SALES,
  sortByValue: false,
};

const metricFor = (suggestion: ChartStarterSuggestion): InsightMetric => ({
  id: "30000000-0000-4000-8000-0000000000ff" as UUID,
  name: "Total Sales",
  sourceTable: TABLE_ID,
  columnName: suggestion.measure?.columnName,
  aggregation: suggestion.aggregation,
});

beforeEach(() => {
  requestHost.mockReset();
  queryDataFrame.mockReset();
  removeDataFrame.mockReset();
  removeDataFrame.mockResolvedValue(undefined);
});

describe("fetchChartStarterAggregate", () => {
  it("groups the metric by the field and reads published data", async () => {
    hostReturns();
    queryDataFrame.mockResolvedValue(
      page([
        ["North", 30],
        ["South", 10],
      ]),
    );

    const aggregate = await fetchChartStarterAggregate(
      INSIGHT,
      sortedBar,
      metricFor(sortedBar),
    );

    expect(requestHost).toHaveBeenCalledWith("fetchData", {
      insight: expect.objectContaining({
        baseTableId: TABLE_ID,
        selectedFields: [REGION.id],
        metrics: [
          expect.objectContaining({ aggregation: "sum", columnName: "Sales" }),
        ],
      }),
      presentation: { dimensions: [REGION.id] },
      exclusive: true,
    });
    // The frame is the card's alone, so it is removed once read.
    expect(removeDataFrame).toHaveBeenCalledWith("frame-1");
    expect(queryDataFrame).toHaveBeenCalledWith("frame-1", {
      offset: 0,
      limit: 12,
      sort: [{ fieldId: METRIC_COLUMN, direction: "desc" }],
    });
    expect(aggregate).toEqual({
      groups: 2,
      points: [
        { label: "North", value: 30 },
        { label: "South", value: 10 },
      ],
    });
  });

  it("reads a line's every date in date order, a page at a time", async () => {
    hostReturns();
    const firstPage = Array.from(
      { length: 500 },
      (_, index): [unknown, number] => [`d${index}`, index],
    );
    queryDataFrame
      .mockResolvedValueOnce(page(firstPage, 520))
      .mockResolvedValueOnce(
        page(
          Array.from({ length: 20 }, (_, index): [unknown, number] => [
            `e${index}`,
            index,
          ]),
          520,
        ),
      );

    const aggregate = await fetchChartStarterAggregate(
      INSIGHT,
      line,
      metricFor(line),
    );

    expect(queryDataFrame.mock.calls.map(([, options]) => options)).toEqual([
      {
        offset: 0,
        limit: 500,
        sort: [{ fieldId: GROUP_COLUMN, direction: "asc" }],
      },
      {
        offset: 500,
        limit: 500,
        sort: [{ fieldId: GROUP_COLUMN, direction: "asc" }],
      },
    ]);
    expect(aggregate.points).toHaveLength(520);
  });

  it("keeps a group without a value as no value, not zero", async () => {
    hostReturns();
    queryDataFrame.mockResolvedValue(
      page([
        ["North", 3],
        ["South", null as unknown as number],
      ]),
    );
    const aggregate = await fetchChartStarterAggregate(
      INSIGHT,
      countBar,
      metricFor(countBar),
    );
    expect(aggregate.points.map((point) => point.value)).toEqual([3, null]);
  });

  it("narrows to the chart's date range and row limit, and nothing else", async () => {
    hostReturns();
    queryDataFrame.mockResolvedValue(page([["North", 1]]));
    const dateRange = {
      fieldId: "30000000-0000-4000-8000-0000000000d1" as UUID,
      range: {
        type: "absolute" as const,
        start: "2026-01-01",
        end: "2026-02-01",
      },
    };
    await fetchChartStarterAggregate(
      {
        ...INSIGHT,
        reporting: {
          dateRange,
          limit: 5,
          totals: true,
          measureIds: ["30000000-0000-4000-8000-0000000000e1" as UUID],
        },
      },
      countBar,
      metricFor(countBar),
    );
    expect(requestHost.mock.calls[0]![1].insight.reporting).toEqual({
      dateRange,
      limit: 5,
    });
  });

  it("sends the metric the pick would save, contract included", async () => {
    hostReturns();
    queryDataFrame.mockResolvedValue(page([["North", 1]]));
    const metric = {
      ...metricFor(sortedBar),
      contract: { kind: "additive" as const },
    };
    await fetchChartStarterAggregate(INSIGHT, sortedBar, metric);
    expect(requestHost.mock.calls[0]![1].insight.metrics).toEqual([metric]);
  });
});

describe("useChartStarterPoints", () => {
  it("limits a sorted bar to its largest groups, as the saved chart does", async () => {
    hostReturns();
    queryDataFrame.mockResolvedValue(page([["North", 1]]));
    const limited = { ...INSIGHT, reporting: { limit: 5 } };
    const metric = metricFor(sortedBar);
    await fetchChartStarterAggregate(limited, sortedBar, metric);
    expect(requestHost.mock.calls[0]![1].insight).toMatchObject({
      reporting: { limit: 5 },
      sorts: [{ field: metricIdToColumnAlias(metric.id), direction: "desc" }],
    });
    // A card with no value order keeps the insight's own (none).
    await fetchChartStarterAggregate(limited, countBar, metricFor(countBar));
    expect(requestHost.mock.calls[1]![1].insight.sorts).toBeUndefined();
  });

  it("reads a line in date order, the sort its chart saves", async () => {
    hostReturns();
    queryDataFrame.mockResolvedValue(page([["2026-01-01", 1]]));
    await fetchChartStarterAggregate(
      { ...INSIGHT, reporting: { limit: 30 } },
      line,
      metricFor(line),
    );
    expect(requestHost.mock.calls[0]![1].insight.sorts).toEqual([
      { field: DAY.columnName, direction: "asc" },
    ]);
  });

  it("asks again when a relative date range moves to a new day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-03-01T23:59:00Z"));
      hostReturns();
      queryDataFrame.mockResolvedValue(page([["North", 1]]));
      const lastWeek = {
        ...INSIGHT,
        reporting: {
          dateRange: {
            fieldId: DAY.id,
            range: { type: "last_complete_days" as const, count: 7 },
          },
        },
      };
      const { result, rerender } = renderHook(
        ({ insight }) =>
          useChartStarterPoints(
            insight,
            countBar,
            "rev-clock",
            metricFor(countBar),
          ),
        { initialProps: { insight: lastWeek } },
      );
      await waitFor(() => expect(result.current.status).toBe("ready"));
      rerender({ insight: { ...lastWeek } });
      expect(requestHost).toHaveBeenCalledTimes(1);

      vi.setSystemTime(new Date("2026-03-02T00:01:00Z"));
      rerender({ insight: { ...lastWeek } });
      await waitFor(() => expect(requestHost).toHaveBeenCalledTimes(2));
    } finally {
      vi.useRealTimers();
    }
  });
});
