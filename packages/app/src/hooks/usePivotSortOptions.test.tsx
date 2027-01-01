import { act, renderHook } from "@testing-library/react";
import type { Insight } from "@dashframe/types";
import { describe, expect, it, vi } from "vite-plus/test";
import { usePivotSortOptions } from "./usePivotSortOptions";

const insight = {
  id: "report",
  name: "Sales",
  source: { sourceType: "dataTable", sourceId: "sales" },
  selectedFields: ["month", "channel"],
  metrics: [
    {
      id: "revenue",
      name: "Revenue",
      sourceTable: "sales",
      aggregation: "sum",
    },
  ],
  reporting: { pivotFields: ["channel"] },
  createdAt: 0,
} satisfies Insight;

function result(fetchData = vi.fn()) {
  return { isReady: true, totalCount: 2, fetchData };
}

describe("usePivotSortOptions", () => {
  it("explains an incompatible viewer dimension selection without loading rows", async () => {
    const fetchData = vi.fn();
    const { result: hook } = renderHook(() =>
      usePivotSortOptions(insight, result(fetchData), ["month"]),
    );

    await act(async () => Promise.resolve());

    expect(fetchData).not.toHaveBeenCalled();
    expect(hook.current).toEqual({
      options: [],
      error:
        "Reset the viewer dimension controls to choose a pivot cell to sort by.",
      retry: undefined,
    });
  });
});
