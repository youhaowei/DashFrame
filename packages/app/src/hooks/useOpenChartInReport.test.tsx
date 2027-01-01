import {
  nativeMutationMock,
  nativeQueryMocks,
} from "@/test/native-query-fixture";
/**
 * useOpenChartInReport — every way into a chart lands on a report.
 *
 * - startChart opens the report on a new chart tab of the table; a report
 *   made for a chart that could not start is deleted again.
 * - openChart places a chart on the report when it is not there yet, then
 *   opens its tab; a failed placement toasts and stays put.
 */
import type { Dashboard } from "@dashframe/types";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const {
  mockCommitBatch,
  mockCreateChartInsight,
  mockNavigate,
  mockToastError,
  server,
} = vi.hoisted(() => ({
  mockCommitBatch: vi.fn(),
  mockCreateChartInsight: vi.fn(),
  mockNavigate: vi.fn(),
  mockToastError: vi.fn(),
  server: { reports: [] as { id: string }[] },
}));

vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  ...nativeQueryMocks(() => ({ data: server.reports })),
  useMutation: nativeMutationMock(() => ({ mutateAsync: mockCommitBatch })),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mockNavigate,
}));
vi.mock("@/hooks/useCreateInsight", () => ({
  useCreateInsight: () => ({ createChartInsight: mockCreateChartInsight }),
}));
vi.mock("sonner", () => ({ toast: { error: mockToastError } }));

import { useReportChartTabs } from "@/lib/reports/chart-tabs";
import { useOpenChartInReport } from "./useOpenChartInReport";

type Command = { path: string; args: Record<string, unknown> };
const TABLE = { id: "table-1", name: "orders" };

function sentCommands(): Command[] {
  return mockCommitBatch.mock.calls.flatMap(
    ([batch]) => (batch as { commands: Command[] }).commands,
  );
}

function hook() {
  return renderHook(() => useOpenChartInReport()).result;
}

beforeEach(() => {
  vi.clearAllMocks();
  useReportChartTabs.setState(useReportChartTabs.getInitialState());
  server.reports = [{ id: "report-1" }];
  mockCommitBatch.mockResolvedValue({});
  mockCreateChartInsight.mockResolvedValue({
    insightId: "insight",
    chartId: "chart",
  });
  mockNavigate.mockResolvedValue(undefined);
});

describe("startChart", () => {
  it("keeps an existing report when its chart could not start", async () => {
    mockCreateChartInsight.mockResolvedValue(null);
    const result = hook();
    await act(async () => {
      await result.current.startChart(
        { kind: "existing", reportId: "report-1" },
        TABLE,
      );
    });
    expect(sentCommands()).toEqual([]);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("refuses a missing existing report", async () => {
    const result = hook();
    let opened: boolean | undefined;
    await act(async () => {
      opened = await result.current.startChart(
        { kind: "existing", reportId: "gone" },
        TABLE,
      );
    });
    expect(opened).toBe(false);
    expect(mockToastError).toHaveBeenCalledWith(
      "That dashboard no longer exists. Pick another one.",
    );
    expect(mockCreateChartInsight).not.toHaveBeenCalled();
    expect(sentCommands()).toEqual([]);
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(
      Object.values(useReportChartTabs.getState().tabsByReport).flat(),
    ).toEqual([]);
  });
});

describe("openChart", () => {
  const report = {
    id: "report-1",
    items: [
      {
        id: "item-1",
        type: "visualization",
        visualizationId: "viz-on-report",
        x: 0,
        y: 0,
        width: 6,
        height: 4,
      },
    ],
  } as unknown as Pick<Dashboard, "id" | "items">;

  it("opens a chart already on the report without placing it again", async () => {
    const result = hook();
    await act(async () => {
      await result.current.openChart(
        { kind: "existing", reportId: "report-1" },
        "viz-on-report",
        [report],
      );
    });
    expect(sentCommands()).toEqual([]);
    expect(mockNavigate).toHaveBeenCalledWith({
      to: "/dashboards/report-1",
      search: { chart: "viz-on-report" },
    });
  });

  it("refuses a report that no longer exists instead of making a new one", async () => {
    const result = hook();
    let opened: boolean | undefined;
    await act(async () => {
      opened = await result.current.openChart(
        { kind: "existing", reportId: "gone" },
        "viz-2",
        [report],
      );
    });
    expect(opened).toBe(false);
    expect(sentCommands()).toEqual([]);
    expect(mockToastError).toHaveBeenCalledWith(
      "That dashboard no longer exists. Pick another one.",
    );
  });
});
