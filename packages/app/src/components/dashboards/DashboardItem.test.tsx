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
});
