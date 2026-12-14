import { nativeMutationMock } from "@/test/native-query-fixture";
/**
 * useCreateInsight — the insight a new chart is built on.
 *
 * - Always a new, empty insight on the table, named after it.
 * - A name already taken on that table gets the first free numeric suffix.
 * - A failure toasts and resolves to null instead of rejecting.
 */

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { mockStart, mockGetAllInsights, mockToastError } = vi.hoisted(() => ({
  mockStart: vi.fn(),
  mockGetAllInsights: vi.fn(),
  mockToastError: vi.fn(),
}));

vi.mock("@/lib/data-access/insights", () => ({
  getAllInsights: mockGetAllInsights,
}));
vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useMutation: nativeMutationMock(() => ({ mutateAsync: mockStart })),
}));
vi.mock("sonner", () => ({ toast: { error: mockToastError } }));

import { useCreateInsight } from "./useCreateInsight";

function insightOn(tableId: string, name: string) {
  return { name, source: { sourceType: "dataTable", sourceId: tableId } };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetAllInsights.mockResolvedValue([]);
  mockStart.mockResolvedValue({
    insightId: "insight-new",
    chartId: "chart-new",
  });
});

async function create() {
  const { result } = renderHook(() => useCreateInsight());
  return act(async () =>
    result.current.createChartInsight("table-1", "orders", "report-1"),
  );
}

describe("useCreateInsight — createChartInsight", () => {
  it("takes the first free suffix among that table's insights only", async () => {
    mockGetAllInsights.mockResolvedValue([
      insightOn("table-1", "orders"),
      insightOn("table-1", "orders (3)"),
      insightOn("table-2", "orders (2)"),
    ]);

    await create();

    expect(mockStart).toHaveBeenCalledWith({
      reportId: "report-1",
      tableId: "table-1",
      name: "orders (2)",
    });
  });

  it("toasts and resolves to null when the insight cannot be created", async () => {
    mockStart.mockRejectedValue(new Error("write failed"));

    const id = await create();

    expect(id).toBeNull();
    expect(mockToastError).toHaveBeenCalledWith("Couldn't start the chart");
  });
});
