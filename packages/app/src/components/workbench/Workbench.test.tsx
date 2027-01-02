import { useShellStore } from "@/lib/stores/shell-store";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  Workbench,
  WorkbenchPaneToggle,
  useCramped,
  useWorkbenchPanes,
} from "./Workbench";

function Page({ artifactType }: { artifactType: string }) {
  const panes = useWorkbenchPanes(artifactType);
  return (
    <Workbench
      leftOpen={panes.leftOpen}
      rightOpen={panes.rightOpen}
      left={<button type="button">Config control</button>}
      right={<button type="button">Inspector control</button>}
    >
      <WorkbenchPaneToggle
        side="left"
        open={panes.leftOpen}
        paneName="Config"
        onToggle={panes.toggleLeft}
      />
      <WorkbenchPaneToggle
        side="right"
        open={panes.rightOpen}
        paneName="Inspector"
        onToggle={panes.toggleRight}
      />
    </Workbench>
  );
}

// Collapsed panes leave the accessibility tree, so `hidden: true` finds them.
const control = (name: string) =>
  screen.getByRole("button", { name, hidden: true });
const paneOf = (name: string) => control(name).closest("aside")!;

beforeEach(() => {
  useShellStore.setState({ workbenchPanes: {} });
});

describe("Workbench", () => {
  it("remembers collapsed panes per artifact type", () => {
    const { unmount } = render(<Page artifactType="insight" />);
    fireEvent.click(
      screen.getByRole("button", { name: "Collapse Inspector pane" }),
    );
    unmount();

    // Another insight opens with the inspector still collapsed…
    const insight = render(<Page artifactType="insight" />);
    expect(paneOf("Inspector control").className).toContain("w-0");
    insight.unmount();

    // …while another kind of artifact keeps its own layout.
    render(<Page artifactType="data-source" />);
    expect(paneOf("Inspector control").className).toContain("w-60");
  });
});

describe("useCramped", () => {
  it("seeds once from layout and preserves state across hidden (width 0) transitions", () => {
    let observerCallback: ResizeObserverCallback | null = null;
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observerCallback = cb;
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    try {
      const element = document.createElement("div");
      const getRect = vi
        .spyOn(element, "getBoundingClientRect")
        .mockReturnValue({ width: 800 } as DOMRect);

      const { result, rerender } = renderHook(
        ({ minWidth }) => useCramped(element, minWidth),
        { initialProps: { minWidth: 976 } },
      );

      // Seeded synchronously before first paint without repeating layout reads.
      expect(result.current).toBe(true);
      rerender({ minWidth: 976 });
      expect(getRect).toHaveBeenCalledTimes(1);

      // Width 0 (hidden tab / display:none) does not flip cramped off.
      act(() => {
        observerCallback?.(
          [{ contentRect: { width: 0 } } as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });
      expect(result.current).toBe(true);

      // Real non-zero resize updates cramped.
      act(() => {
        observerCallback?.(
          [{ contentRect: { width: 1200 } } as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });
      expect(result.current).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
