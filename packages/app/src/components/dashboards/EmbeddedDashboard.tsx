import { DashboardGrid } from "@/components/dashboards/DashboardGrid";
import { VisualizationSetup } from "@/components/providers/VisualizationSetup";
import { ThemeProvider } from "@/components/theme-provider";
import { api } from "@dashframe/convex-backend/api";
import { TooltipProvider } from "@wystack/ui-react";
import { useQuery_experimental as useQuery } from "convex/react";
import type { DashboardEmbedMessage } from "@dashframe/types";
import { useEffect, useRef, useState } from "react";

// These are reporting snapshots. Wait five minutes after a completed refresh,
// and skip background work until the report is visible again.
const interval = 5 * 60_000;
// Leave ten seconds for the host’s two-minute transfer deadline to settle.
const requestTimeout = 130_000;

function parentOrigin() {
  const ancestor = location.ancestorOrigins?.[0];
  if (ancestor) return ancestor;
  try {
    return new URL(document.referrer).origin;
  } catch {
    return undefined;
  }
}

function useEmbedMessages(loaded: boolean, id: string) {
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!loaded || window.parent === window) return;
    const origin = parentOrigin();
    const element = content.current;
    if (!origin || origin === "null" || !element) return;
    const controller = new AbortController();
    let frame = 0;
    let previous = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!previous && element.querySelector('[aria-busy="true"]')) return;
        const height = Math.ceil(element.getBoundingClientRect().height);
        if (!height || height === previous) return;
        const message: DashboardEmbedMessage = {
          type: "dashframe:embed",
          event: previous ? "resize" : "ready",
          height,
        };
        window.parent.postMessage(message, origin);
        if (!previous) busy?.disconnect();
        previous = height;
      });
    };
    let resize: ResizeObserver | undefined;
    let busy: MutationObserver | undefined;
    // Read the same runtime allowlist as frame-ancestors, including on a built host.
    void fetch(location.pathname, {
      method: "HEAD",
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    })
      .then((response) => {
        if (
          controller.signal.aborted ||
          !response.ok ||
          !response.headers
            .get("X-DashFrame-Embed-Origins")
            ?.split(" ")
            .includes(origin)
        )
          return;
        resize = new ResizeObserver(schedule);
        busy = new MutationObserver(schedule);
        resize.observe(element);
        busy.observe(element, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["aria-busy"],
        });
        schedule();
      })
      .catch(() => {
        /* Missing policy: stay silent. */
      });
    return () => {
      controller.abort();
      cancelAnimationFrame(frame);
      resize?.disconnect();
      busy?.disconnect();
    };
  }, [loaded, id]);
  return content;
}

export function EmbeddedDashboard({ id, host }: { id: string; host: string }) {
  const query = useQuery({ query: api.app.getDashboard, args: { id } });
  const dashboard = query.status === "success" ? query.data : undefined;
  const [stale, setStale] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const content = useEmbedMessages(loaded && Boolean(dashboard), id);
  const ready = Boolean(dashboard);
  useEffect(() => {
    if (!ready) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let running: AbortController | undefined;
    let due = 0;
    async function refresh() {
      if (document.hidden || running) return;
      const controller = new AbortController();
      running = controller;
      const timeout = setTimeout(() => controller.abort(), requestTimeout);
      try {
        const response = await fetch(
          new URL("/api/embed/dashboards/" + id + "/refresh", host),
          { method: "POST", signal: controller.signal },
        );
        if (!response.ok) throw new Error("Refresh failed");
        await response.json();
        if (!disposed) setStale(false);
      } catch {
        if (!disposed) setStale(true);
      } finally {
        clearTimeout(timeout);
        running = undefined;
        if (!disposed) {
          setLoaded(true);
          due = Date.now() + interval;
          timer = setTimeout(refresh, interval);
        }
      }
    }
    function resume() {
      if (Date.now() >= due) {
        clearTimeout(timer);
        void refresh();
      }
    }
    document.addEventListener("visibilitychange", resume);
    void refresh();
    return () => {
      disposed = true;
      running?.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [ready, id, host]);
  let status = "This report is empty.";
  if (dashboard === undefined || (dashboard?.items.length && !loaded))
    status = "Loading report…";
  if (query.status === "error" || dashboard === null)
    status = "Report unavailable. Reload to try again.";
  return (
    <ThemeProvider>
      <TooltipProvider>
        <VisualizationSetup>
          <main
            className="h-full overflow-y-auto bg-surface-base font-sans text-neutral-fg"
            aria-label={dashboard?.name}
          >
            <div ref={content} className="flow-root">
              {stale && (
                <p role="alert" className="px-4 pt-3 text-sm">
                  Refresh failed. Data may be out of date. The report will retry
                  automatically.
                </p>
              )}
              {dashboard?.items.length && loaded ? (
                <DashboardGrid dashboard={dashboard} isEditable={false} />
              ) : (
                <p role="status" className="p-4 text-sm">
                  {status}
                </p>
              )}
            </div>
          </main>
        </VisualizationSetup>
      </TooltipProvider>
    </ThemeProvider>
  );
}
