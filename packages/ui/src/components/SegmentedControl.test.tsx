import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

import { SegmentedControl } from "./SegmentedControl";

const OPTIONS = [
  { value: "unclassified", label: "Unclassified" },
  { value: "sensitive", label: "Sensitive" },
  { value: "cleared", label: "Safe" },
] as const;

describe("SegmentedControl", () => {
  it("moves the choice and focus with arrow, Home, and End keys, wrapping at the ends", () => {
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
    fireEvent.keyDown(safe, { key: "End" });
    expect(onValueChange).toHaveBeenLastCalledWith("cleared");
  });
});
