import { DashboardGrid } from "@/components/dashboards/DashboardGrid";
import { VisualizationSetup } from "@/components/providers/VisualizationSetup";
import { ThemeProvider } from "@/components/theme-provider";
import { api } from "@dashframe/convex-backend/api";
import { TooltipProvider } from "@wystack/ui-react";
import { useQuery_experimental as useQuery } from "convex/react";
import { useEffect, useState } from "react";

// These are reporting snapshots. Wait five minutes after a completed refresh,
// and skip background work until the report is visible again.
const interval = 5 * 60_000;
// Leave ten seconds for the host’s two-minute transfer deadline to settle.
const requestTimeout = 130_000;

export function EmbeddedDashboard({ id, host }: { id: string; host: string }) {
  const query = useQuery({ query: api.app.getDashboard, args: { id } });
  const dashboard = query.status === "success" ? query.data : undefined;
  const [stale, setStale] = useState(false);
  const [loaded, setLoaded] = useState(false);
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
          </main>
        </VisualizationSetup>
      </TooltipProvider>
    </ThemeProvider>
  );
}
