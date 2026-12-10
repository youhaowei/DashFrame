import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

import { SegmentedControl } from "./SegmentedControl";

const OPTIONS = [
  { value: "unclassified", label: "Unclassified" },
  { value: "sensitive", label: "Sensitive" },
  { value: "cleared", label: "Safe" },
] as const;

describe("SegmentedControl", () => {
  it("is one radio group with a single tab stop on the checked segment", () => {
    render(
      <SegmentedControl
        label="Sensitivity"
        value="sensitive"
        options={OPTIONS}
        onValueChange={() => {}}
      />,
    );
    screen.getByRole("radiogroup", { name: "Sensitivity" });
    const radios = screen.getAllByRole("radio");
    expect(radios.map((radio) => radio.getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
      "false",
    ]);
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);
  });

  it("moves the choice and focus with arrow keys, wrapping at the ends", () => {
    const onValueChange = vi.fn();
    render(
      <SegmentedControl
        label="Sensitivity"
        value="cleared"
        options={OPTIONS}
        onValueChange={onValueChange}
      />,
    );
    const safe = screen.getByRole("radio", { name: "Safe" });
    fireEvent.keyDown(safe, { key: "ArrowRight" });
    expect(onValueChange).toHaveBeenLastCalledWith("unclassified");
    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "Unclassified" }),
    );
    fireEvent.keyDown(safe, { key: "ArrowLeft" });
    expect(onValueChange).toHaveBeenLastCalledWith("sensitive");
    fireEvent.keyDown(safe, { key: "Home" });
    expect(onValueChange).toHaveBeenLastCalledWith("unclassified");
  });
});
