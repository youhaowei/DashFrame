import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";
import { ConvexSource } from "./ConvexSource";

vi.mock("@/data/runtime", () => ({
  getRuntimeConfig: () => ({ mode: "local", url: "http://localhost" }),
  hostHeaders: () => ({}),
}));

it("retries opening an imported table without creating a second live source", async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        columns: [{ name: "count", type: "number", sample: "1" }],
        signature: "s",
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ tableId: "existing", name: "Weekly" }),
    );
  vi.stubGlobal("fetch", send);
  try {
    const select = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("tab");
    function Picker() {
      const [open, setOpen] = useState(true);
      return (
        <ConvexSource open={open} setOpen={setOpen} onTableSelect={select} />
      );
    }
    render(<Picker />);
    fireEvent.change(screen.getByLabelText("Deployment URL"), {
      target: { value: "https://example.convex.cloud" },
    });
    fireEvent.change(screen.getByLabelText("Public query"), {
      target: { value: "datasets:rows" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review fields" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Import selected" }),
    );
    await screen.findByRole("button", { name: "Open table" });
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: /Convex/ }));
    fireEvent.click(screen.getByRole("button", { name: "Open table" }));
    expect(select.mock.calls).toEqual([
      ["existing", "Weekly"],
      ["existing", "Weekly"],
    ]);
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
