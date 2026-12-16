import { ChartEngineProvider } from "@/components/providers/ChartEngineProvider";
import type { SeriesColor } from "@dashframe/types";
import * as ui from "@dashframe/ui";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { ReactElement } from "react";
import { SeriesColors } from "./SeriesColors";

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
});

// Load the series inside act so its effects flush before any click. findBy*
// can return the trigger after the load commits but before React flushes the
// effects (setImmediate in Node, which can lose to RTL's setTimeout(0) under
// load), and Base UI then drops the click.
async function renderLoaded(element: ReactElement) {
  return act(async () => render(element));
}

function connectorFor(values: unknown[]) {
  return {
    query: vi
      .fn()
      .mockResolvedValue({ toArray: () => values.map((val) => ({ val })) }),
  };
}

it("picks palette colors from the popover and resets one to its default", async () => {
  const connector = connectorFor(["A", "B"]);
  const onChange = vi.fn();
  const panel = (color?: SeriesColor) => (
    <ChartEngineProvider connector={connector}>
      <SeriesColors
        frameId="orders"
        column="series"
        entries={color ? [{ value: "B", color }] : []}
        onOrderChange={vi.fn()}
        onChange={onChange}
      />
    </ChartEngineProvider>
  );
  const view = await renderLoaded(panel());
  fireEvent.click(view.getByRole("button", { name: "Color for B" }));
  expect(
    (
      await screen.findByRole<HTMLButtonElement>("button", {
        name: "Reset to default",
      })
    ).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Soft Orange" }));
  expect(onChange).toHaveBeenLastCalledWith("B", "soft-2");

  view.rerender(panel("soft-2"));
  expect(
    screen
      .getByRole("button", { name: "Soft Orange" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    screen.getByRole("button", { name: "Orange" }).getAttribute("aria-pressed"),
  ).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
  expect(onChange).toHaveBeenLastCalledWith("B", undefined);
});

it("previews custom color drags across rerenders and commits only a native change", async () => {
  const connector = connectorFor(["A", "B"]);
  const onChange = vi.fn();
  const panel = () => (
    <ChartEngineProvider connector={connector}>
      <SeriesColors
        frameId="orders"
        column="series"
        entries={[]}
        onOrderChange={vi.fn()}
        onChange={onChange}
      />
    </ChartEngineProvider>
  );
  const view = await renderLoaded(panel());
  const trigger = view.getByRole("button", { name: "Color for B" });
  fireEvent.click(trigger);
  const picker =
    await screen.findByLabelText<HTMLInputElement>("Custom color for B");
  picker.style.setProperty("--dashframe-series-2", "#c14e03");
  fireEvent.click(picker);
  expect(picker.value).toBe("#c14e03");
  fireEvent.input(picker, { target: { value: "#112233" } });
  fireEvent.input(picker, { target: { value: "#abcdef" } });
  view.rerender(panel());
  expect(onChange).not.toHaveBeenCalled();
  expect(picker.value).toBe("#abcdef");
  expect(trigger.querySelector("rect")?.getAttribute("fill")).toBe("#abcdef");
  fireEvent.change(picker);
  expect(onChange.mock.calls).toEqual([["B", "#abcdef"]]);
});

it("reorders visible series, including (Empty), without losing filtered categories and resets independently of colors", async () => {
  const sortableList = vi.spyOn(ui, "SortableList");
  const connector = connectorFor(["", "A", "B"]);
  const onOrderChange = vi.fn();
  const onChange = vi.fn();
  const panel = (seriesOrder?: string[]) => (
    <ChartEngineProvider connector={connector}>
      <SeriesColors
        frameId="orders"
        column="series"
        entries={[]}
        seriesOrder={seriesOrder}
        onChange={onChange}
        onOrderChange={onOrderChange}
      />
    </ChartEngineProvider>
  );
  const reorder = (order: string[]) => {
    const props = sortableList.mock.calls.at(-1)![0];
    act(() =>
      props.onReorder(
        order.map((value) => props.items.find((i) => i.value === value)!),
      ),
    );
  };
  const view = await renderLoaded(panel(["B", "missing"]));
  // SortableList drops the drag overlay for a falsy id, so "" needs a prefix.
  expect(sortableList.mock.calls.at(-1)![0].items.map((i) => i.id)).toEqual([
    "series:B",
    "series:",
    "series:A",
  ]);
  reorder(["", "B", "A"]);
  expect(onOrderChange).toHaveBeenLastCalledWith(["", "missing", "B", "A"]);
  view.rerender(panel(["", "missing", "B", "A"]));
  reorder(["A", "", "B"]);
  expect(onOrderChange).toHaveBeenLastCalledWith(["A", "missing", "", "B"]);
  fireEvent.click(view.getByRole("button", { name: "Reset order" }));
  expect(onOrderChange).toHaveBeenLastCalledWith([]);
  view.rerender(panel());
  expect(view.queryByRole("button", { name: "Reset order" })).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
  sortableList.mockRestore();
});

it("keeps numeric series in value order without drag handles", async () => {
  const view = await renderLoaded(
    <ChartEngineProvider connector={connectorFor([2, 10])}>
      <SeriesColors
        frameId="orders"
        column="series"
        entries={[]}
        seriesOrder={["10"]}
        onChange={vi.fn()}
        onOrderChange={vi.fn()}
      />
    </ChartEngineProvider>,
  );
  expect(
    view
      .getAllByRole("button", { name: /^Color for / })
      .map((b) => b.getAttribute("aria-label")),
  ).toEqual(["Color for 2", "Color for 10"]);
  expect(view.queryByRole("button", { name: "Drag to reorder" })).toBeNull();
});
