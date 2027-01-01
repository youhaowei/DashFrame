import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { EmbeddedDashboard } from "./EmbeddedDashboard";

vi.mock("convex/react", () => ({
  useQuery_experimental: () => ({ status: "success", data: { items: [{}] } }),
}));
vi.mock("./DashboardGrid", () => ({
  DashboardGrid: ({ isEditable }: { isEditable: boolean }) =>
    isEditable ? "editor" : <div>viewer</div>,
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

it.each([
  { allowed: true, height: 136, scenario: "a two-row tile with a tiny chart" },
  {
    allowed: true,
    height: 501.2,
    scenario: "a tile that never finishes loading",
  },
  { allowed: false, height: 501.2, scenario: "a disallowed parent" },
])(
  "reports measurable layout only to allowed parents with $scenario",
  async ({ allowed, height }) => {
    vi.useFakeTimers();
    const postMessage = vi.fn();
    vi.stubGlobal("parent", { postMessage });
    vi.spyOn(document, "referrer", "get").mockReturnValue(
      "https://hub.test/report",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) =>
        init.method === "HEAD"
          ? new Response(null, {
              headers: {
                "X-DashFrame-Embed-Origins": allowed
                  ? "https://hub.test https://other.test"
                  : "https://hub.test.evil",
              },
            })
          : Response.json({ refreshed: 0 }),
      ),
    );
    let resize = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const { unmount } = render(
      <EmbeddedDashboard id="report" host="https://example.test" />,
    );
    const tick = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
    await tick();
    const viewer = screen.getByText("viewer");
    viewer.style.height = "8px";
    const rect = vi
      .spyOn(viewer.parentElement!, "getBoundingClientRect")
      .mockReturnValue({ height } as DOMRect);
    viewer.setAttribute("aria-busy", "true");
    resize();
    await tick();
    expect(postMessage).toHaveBeenCalledTimes(allowed ? 1 : 0);
    rect.mockReturnValue({ height: 300 } as DOMRect);
    resize();
    resize();
    await tick();
    resize();
    await tick();
    expect(postMessage.mock.calls).toEqual(
      allowed
        ? [
            [
              {
                type: "dashframe:embed",
                event: "ready",
                height: Math.ceil(height),
              },
              "https://hub.test",
            ],
            [
              { type: "dashframe:embed", event: "resize", height: 300 },
              "https://hub.test",
            ],
          ]
        : [],
    );
    unmount();
  },
);
