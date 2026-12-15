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
