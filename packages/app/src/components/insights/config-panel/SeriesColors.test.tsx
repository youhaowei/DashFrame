import { ChartEngineProvider } from "@/components/providers/ChartEngineProvider";
import { fireEvent, render } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";
import { SeriesColors } from "./SeriesColors";

it("previews drag events across rerenders and commits only a native change", async () => {
  const connector = {
    query: vi
      .fn()
      .mockResolvedValue({ toArray: () => [{ val: "A" }, { val: "B" }] }),
  };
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
  const view = render(panel());
  const picker = await view.findByLabelText<HTMLInputElement>(
    "Choose custom B color",
  );
  picker.style.setProperty("--dashframe-series-2", "#c14e03");
  fireEvent.click(picker);
  expect(picker.value).toBe("#c14e03");
  fireEvent.input(picker, { target: { value: "#112233" } });
  fireEvent.input(picker, { target: { value: "#abcdef" } });
  view.rerender(panel());
  expect(onChange).not.toHaveBeenCalled();
  expect(picker.value).toBe("#abcdef");
  expect(
    picker.parentElement!.querySelector("rect")?.getAttribute("fill"),
  ).toBe("#abcdef");
  fireEvent.change(picker);
  expect(onChange.mock.calls).toEqual([["B", "#abcdef"]]);
});

it("moves visible series without losing filtered categories and resets independently of colors", async () => {
  const connector = {
    query: vi.fn().mockResolvedValue({
      toArray: () => ["", "A", "B"].map((val) => ({ val })),
    }),
  };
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
  const view = render(panel(["B", "missing"]));
  expect(
    (await view.findByLabelText<HTMLButtonElement>("Move B up")).disabled,
  ).toBe(true);
  expect(view.getByLabelText<HTMLButtonElement>("Move A down").disabled).toBe(
    true,
  );
  const picker = view.getByLabelText<HTMLInputElement>("Choose custom B color");
  picker.style.setProperty("--dashframe-series-3", "#008787");
  fireEvent.focus(picker);
  expect(picker.value).toBe("#008787");
  fireEvent.click(view.getByLabelText("Move B down"));
  expect(onOrderChange).toHaveBeenLastCalledWith(["", "missing", "B", "A"]);
  view.rerender(panel(["", "missing", "B", "A"]));
  fireEvent.click(view.getByLabelText("Move B up"));
  expect(onOrderChange).toHaveBeenLastCalledWith(["B", "missing", "", "A"]);
  fireEvent.click(view.getByText("Reset order"));
  expect(onOrderChange).toHaveBeenLastCalledWith([]);
  view.rerender(panel());
  expect(view.queryByText("Reset order")).toBeNull();
  expect(
    view.getByLabelText<HTMLButtonElement>("Move (Empty) up").disabled,
  ).toBe(true);
  expect(onChange).not.toHaveBeenCalled();
});
