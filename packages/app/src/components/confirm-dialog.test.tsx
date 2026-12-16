import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useConfirmDialogStore } from "@/lib/stores/confirm-dialog-store";
import { ConfirmDialog } from "./confirm-dialog";

describe("ConfirmDialog", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useConfirmDialogStore.getState().close();
  });

  it("ignores outside clicks and closes without confirming on Cancel", () => {
    const onConfirm = vi.fn();
    useConfirmDialogStore.getState().confirm({
      title: "Delete item",
      description: "This action cannot be undone.",
      onConfirm,
    });

    render(<ConfirmDialog />);
    // An alert dialog: a click outside must not count as an answer.
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    expect(
      screen.getByRole("alertdialog", { name: "Delete item" }),
    ).toBeTruthy();
    expect(useConfirmDialogStore.getState().isOpen).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onConfirm).not.toHaveBeenCalled();
    expect(useConfirmDialogStore.getState().isOpen).toBe(false);
    expect(useConfirmDialogStore.getState().config).toBeNull();
  });
});
