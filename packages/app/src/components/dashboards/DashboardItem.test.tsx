import { nativeMutationMock } from "@/test/native-query-fixture";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  commit: vi.fn(async (_args: unknown): Promise<void> => {}),
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}));

vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useMutation: nativeMutationMock(() => ({ mutateAsync: mocks.commit })),
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/components/visualizations/VisualizationDisplay", () => ({
  VisualizationDisplay: () => <div>chart</div>,
}));
vi.mock("@/components/shelf/sources", () => ({
  PutTileChartOnShelfButton: () => null,
}));
vi.mock("./OverridePopover", () => ({ OverridePopover: () => null }));

import { DashboardItem } from "./DashboardItem";

const item = {
  id: "tile" as never,
  type: "visualization" as const,
  visualizationId: "viz" as never,
  x: 6,
  y: 2,
  width: 6,
  height: 5,
  overrides: { limit: 5 },
};

describe("DashboardItem removal", () => {
  beforeEach(() => {
    mocks.commit.mockReset();
    mocks.commit.mockImplementation(async () => {});
    mocks.toast.mockClear();
    mocks.toast.error.mockClear();
  });

  type Action = { action: { label: string; onClick: () => void } };
  const undoAction = () =>
    (mocks.toast.mock.calls[0] as [string, Action])[1].action;

  it("offers Undo that restores the removed tile exactly", async () => {
    render(<DashboardItem item={item} dashboardId="report" isEditable />);
    await userEvent.click(screen.getByRole("button", { name: "Remove item" }));

    expect(mocks.commit).toHaveBeenCalledWith({
      commands: [
        {
          path: "removeDashboardItemCmd",
          args: { dashboardId: "report", itemId: "tile" },
        },
      ],
    });
    const undo = undoAction();
    expect(undo.label).toBe("Undo");
    undo.onClick();
    expect(mocks.commit).toHaveBeenLastCalledWith({
      commands: [
        {
          path: "addDashboardItemCmd",
          args: {
            dashboardId: "report",
            item: {
              id: "tile",
              type: "visualization",
              visualizationId: "viz",
              x: 6,
              y: 2,
              width: 6,
              height: 5,
              overrides: { limit: 5 },
            },
          },
        },
      ],
    });
  });

  it("restores once on a double click and offers Retry when it fails", async () => {
    render(<DashboardItem item={item} dashboardId="report" isEditable />);
    await userEvent.click(screen.getByRole("button", { name: "Remove item" }));
    let fail!: (error: Error) => void;
    mocks.commit.mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          fail = reject;
        }),
    );

    const undo = undoAction();
    undo.onClick();
    undo.onClick();
    expect(mocks.commit).toHaveBeenCalledTimes(2);

    fail(new Error("Dashboard item id already used"));
    await vi.waitFor(() => expect(mocks.toast.error).toHaveBeenCalled());
    const [message, options] = mocks.toast.error.mock.calls[0] as [
      string,
      Action,
    ];
    expect(message).toBe("Couldn't restore the item");
    expect(options.action.label).toBe("Retry");
    options.action.onClick();
    expect(mocks.commit).toHaveBeenCalledTimes(3);
    expect(mocks.commit).toHaveBeenLastCalledWith(
      mocks.commit.mock.calls[1]![0],
    );
  });
});

describe("DashboardItem keyboard arrangement", () => {
  it("moves with the arrow keys and resizes with Shift from the handle", async () => {
    const onArrangeByKey = vi.fn();
    render(
      <DashboardItem
        item={item}
        dashboardId="report"
        isEditable
        onArrangeByKey={onArrangeByKey}
      />,
    );
    screen.getByRole("button", { name: "Move or resize item" }).focus();
    await userEvent.keyboard("{ArrowDown}{Shift>}{ArrowRight}{/Shift}");
    expect(onArrangeByKey.mock.calls).toEqual([
      ["tile", "ArrowDown", false],
      ["tile", "ArrowRight", true],
    ]);
  });
});
