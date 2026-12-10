import {
  nativeMutationMock,
  hostMutationMock,
} from "@/test/native-query-fixture";
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { getBreakpointFromWidth } from "react-grid-layout/build/responsiveUtils";

const mocks = vi.hoisted(() => ({
  gridProps: null as Record<string, unknown> | null,
  arrangeHandlers: new Map<
    string,
    (
      itemId: string,
      key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
      resize: boolean,
    ) => void
  >(),
  updateItems: vi.fn(async () => {}),
}));

// Partial-mock the WyStack client: keep `createApi` (so `api` builds real
// refs) and replace only `useMutation`. This consumer uses a single mutation
// (`api.commitBatch`), so the mock ignores the ref and always returns
// the same `mutateAsync` spy.
vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useMutation: nativeMutationMock(() => ({ mutateAsync: mocks.updateItems })),
}));
vi.mock("@/data/host", () => ({
  useHostMutation: hostMutationMock(() => ({ mutateAsync: mocks.updateItems })),
}));

vi.mock("react-grid-layout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-grid-layout")>();
  return {
    ...actual,
    WidthProvider: (Grid: unknown) => Grid,
    Responsive: (props: Record<string, unknown>) => {
      mocks.gridProps = props;
      return <div>{props.children as React.ReactNode}</div>;
    },
  };
});

vi.mock("./DashboardItem", () => ({
  DashboardItem: ({
    item,
    onArrangeByKey,
  }: {
    item: { id: string };
    onArrangeByKey?: (
      itemId: string,
      key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
      resize: boolean,
    ) => void;
  }) => {
    if (onArrangeByKey) mocks.arrangeHandlers.set(item.id, onArrangeByKey);
    return <div>item</div>;
  },
}));

import {
  DashboardGrid,
  REPORT_GRID_BREAKPOINTS,
  projectReportLayouts,
} from "./DashboardGrid";

const dashboard = {
  id: "dashboard",
  name: "Dashboard",
  createdAt: 0,
  items: [
    {
      id: "first",
      type: "markdown" as const,
      content: "First",
      x: 0,
      y: 0,
      width: 4,
      height: 4,
    },
    {
      id: "second",
      type: "markdown" as const,
      content: "Second",
      x: 4,
      y: 0,
      width: 4,
      height: 4,
    },
  ],
};

describe("DashboardGrid canonical layout persistence", () => {
  beforeEach(() => {
    mocks.gridProps = null;
    mocks.arrangeHandlers.clear();
    mocks.updateItems.mockReset();
    mocks.updateItems.mockResolvedValue(undefined);
  });

  it("ignores responsive projections and batches an intentional desktop edit", () => {
    render(<DashboardGrid dashboard={dashboard} isEditable />);
    expect(mocks.gridProps?.onLayoutChange).toBeUndefined();

    act(() => {
      (mocks.gridProps!.onBreakpointChange as (breakpoint: string) => void)(
        "xs",
      );
    });
    act(() => {
      (mocks.gridProps!.onDragStop as (layout: unknown[]) => void)([
        { i: "first", x: 0, y: 0, w: 2, h: 4 },
      ]);
    });
    expect(mocks.updateItems).not.toHaveBeenCalled();

    act(() => {
      (mocks.gridProps!.onBreakpointChange as (breakpoint: string) => void)(
        "lg",
      );
    });
    act(() => {
      (mocks.gridProps!.onDragStop as (layout: unknown[]) => void)([
        { i: "first", x: 1, y: 2, w: 4, h: 4 },
        { i: "second", x: 7, y: 3, w: 4, h: 4 },
      ]);
    });

    expect(mocks.updateItems).toHaveBeenCalledWith({
      commands: [
        {
          path: "updateDashboardItemCmd",
          args: {
            dashboardId: "dashboard",
            itemId: "first",
            updates: { x: 1, y: 2, width: 4, height: 4 },
          },
        },
        {
          path: "updateDashboardItemCmd",
          args: {
            dashboardId: "dashboard",
            itemId: "second",
            updates: { x: 7, y: 3, width: 4, height: 4 },
          },
        },
      ],
    });
  });

  it("accumulates rapid keyboard moves and resizes while earlier mutations are pending", () => {
    mocks.updateItems.mockImplementation(() => new Promise(() => {}));
    render(<DashboardGrid dashboard={dashboard} isEditable />);
    const arrange = mocks.arrangeHandlers.get("first");
    if (!arrange) throw new Error("Missing onArrange handler");

    act(() => {
      arrange("first", "ArrowRight", false);
      arrange("first", "ArrowRight", false);
      arrange("first", "ArrowDown", true);
    });

    expect(mocks.updateItems).toHaveBeenCalledTimes(3);
    const updates = mocks.updateItems.mock.calls.map((call) => {
      const arg = (
        call as unknown as [
          {
            commands: Array<{
              args: { itemId: string; updates: Record<string, number> };
            }>;
          },
        ]
      )[0];
      return arg.commands.find((c) => c.args.itemId === "first")?.args.updates;
    });
    expect(updates).toEqual([
      { x: 1, y: 0, width: 4, height: 4 },
      { x: 2, y: 0, width: 4, height: 4 },
      { x: 2, y: 0, width: 4, height: 5 },
    ]);
  });
});

describe("DashboardGrid responsive layout", () => {
  beforeEach(() => {
    mocks.gridProps = null;
  });

  it("keeps a 6+6 report in two columns in a 960px laptop report pane", () => {
    // The grid gets these breakpoints, and the library picks from them.
    render(<DashboardGrid dashboard={dashboard} isEditable />);
    expect(mocks.gridProps?.breakpoints).toBe(REPORT_GRID_BREAKPOINTS);
    expect(getBreakpointFromWidth(REPORT_GRID_BREAKPOINTS, 960)).toBe("lg");
    expect(getBreakpointFromWidth(REPORT_GRID_BREAKPOINTS, 700)).toBe("md");
    const { lg } = projectReportLayouts([
      { id: "a", x: 0, y: 0, width: 6, height: 5 },
      { id: "b", x: 6, y: 0, width: 6, height: 5 },
    ]);
    expect(lg.map(({ x, w }) => [x, w])).toEqual([
      [0, 6],
      [6, 6],
    ]);
  });

  it("halves spans without overlap, then stacks in reading order", () => {
    const { md, sm } = projectReportLayouts([
      { id: "c", x: 0, y: 4, width: 12, height: 2 },
      { id: "b", x: 6, y: 0, width: 3, height: 4 },
      { id: "a", x: 0, y: 0, width: 3, height: 4 },
      { id: "d", x: 3, y: 0, width: 3, height: 4 },
    ]);
    const row = md
      .filter((item) => item.y === 0)
      .sort((a, b) => a.x - b.x)
      .map(({ i, x, w }) => [i, x, w]);
    expect(row).toEqual([
      ["a", 0, 2],
      ["d", 2, 1],
      ["b", 3, 2],
    ]);
    expect(sm.map(({ i, y }) => [i, y])).toEqual([
      ["a", 0],
      ["d", 4],
      ["b", 8],
      ["c", 12],
    ]);
  });

  it("offers no drag or resize affordance where the layout is read-only", () => {
    render(<DashboardGrid dashboard={dashboard} isEditable />);
    expect(mocks.gridProps?.isResizable).toBe(true);
    expect(mocks.gridProps?.resizeHandle).toBeTruthy();
    act(() => {
      (mocks.gridProps!.onBreakpointChange as (breakpoint: string) => void)(
        "md",
      );
    });
    expect(mocks.gridProps?.isDraggable).toBe(false);
    expect(mocks.gridProps?.isResizable).toBe(false);
    expect(mocks.gridProps?.resizeHandle).toBeUndefined();
  });
});
