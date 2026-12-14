import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { EmbeddedDashboard } from "./EmbeddedDashboard";

vi.mock("convex/react", () => ({
  useQuery_experimental: () => ({ status: "success", data: { items: [{}] } }),
}));
vi.mock("./DashboardGrid", () => ({
  DashboardGrid: ({ isEditable }: { isEditable: boolean }) =>
    isEditable ? "editor" : "viewer",
}));
vi.mock("@/components/providers/VisualizationSetup", () => ({
  VisualizationSetup: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock("@/components/theme-provider", () => ({
  ThemeProvider: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock("@wystack/ui-react", () => ({
  TooltipProvider: ({ children }: React.PropsWithChildren) => children,
}));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it("keeps the viewer on failures, skips hidden periods, and cancels on unmount", async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(Response.json({ refreshed: 1 }))
    .mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal("fetch", fetch);
  const { unmount } = render(
    <EmbeddedDashboard id="report" host="https://example.test" />,
  );
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  await advance(0);
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(screen.getByText("viewer")).toBeTruthy();
  hidden.mockReturnValue(true);
  await advance(600000);
  expect(fetch).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  await advance(0);
  expect(screen.queryByRole("alert")).toBeNull();
  await advance(900000);
  expect(fetch).toHaveBeenCalledTimes(3);
  unmount();
  expect(fetch.mock.calls[2]?.[1]?.signal?.aborted).toBe(true);
});
