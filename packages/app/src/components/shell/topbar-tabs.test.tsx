import { PlatformProvider } from "@/lib/platform";
import type { WorkbenchTabItem } from "@dashframe/ui";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  TopBarTabsProvider,
  useRegisteredTopBarTabs,
  useTopBarTabs,
  type TopBarTabs,
} from "./topbar-tabs";

const items: WorkbenchTabItem[] = [
  { id: "new", label: "Chart", pinned: "end", dashed: true },
  { id: "data", label: "Data", pinned: "start" },
  { id: "a", label: "Revenue", closable: true },
  { id: "b", label: "Orders" },
];

function tabsOf(overrides: Partial<TopBarTabs> = {}): TopBarTabs {
  return {
    label: "Canvas views",
    tabs: items,
    activeId: "data",
    onSelect: () => {},
    ...overrides,
  };
}

function Binder({ tabs }: { tabs: TopBarTabs | null }) {
  useTopBarTabs(tabs);
  return null;
}

function Slot() {
  const tabs = useRegisteredTopBarTabs();
  return (
    <output data-testid="slot">
      {tabs ? `${tabs.label}:${tabs.activeId}` : "empty"}
    </output>
  );
}

const slot = () => screen.getByTestId("slot").textContent;

describe("useTopBarTabs with overlapping pages", () => {
  const shell = (children: React.ReactNode) => (
    <PlatformProvider>
      <TopBarTabsProvider>
        <Slot />
        {children}
      </TopBarTabsProvider>
    </PlatformProvider>
  );

  it("gives the slot back to the page still mounted when a later one unmounts first", () => {
    const onSelectA = vi.fn();
    const { rerender } = render(
      shell(
        <Binder key="a" tabs={tabsOf({ label: "A", onSelect: onSelectA })} />,
      ),
    );
    rerender(
      shell(
        <>
          <Binder key="a" tabs={tabsOf({ label: "A", onSelect: onSelectA })} />
          <Binder key="b" tabs={tabsOf({ label: "B" })} />
        </>,
      ),
    );
    expect(slot()).toBe("B:data");

    // B goes away (an aborted navigation) while A stays on screen.
    rerender(
      shell(
        <Binder key="a" tabs={tabsOf({ label: "A", onSelect: onSelectA })} />,
      ),
    );
    expect(slot()).toBe("A:data");

    // A's shortcuts are live again too.
    fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });
    expect(onSelectA).toHaveBeenCalledWith("a");
  });

  it("does not let a superseded page retake the slot after passing null", () => {
    const pages = (a: TopBarTabs | null) =>
      shell(
        <>
          <Binder key="a" tabs={a} />
          <Binder key="b" tabs={tabsOf({ label: "B" })} />
        </>,
      );
    const { rerender } = render(pages(tabsOf({ label: "A" })));
    rerender(pages(null));
    rerender(pages(tabsOf({ label: "A" })));
    expect(slot()).toBe("B:data");
    // …and A's unmount leaves B in place.
    rerender(shell(<Binder key="b" tabs={tabsOf({ label: "B" })} />));
    expect(slot()).toBe("B:data");
  });
});
