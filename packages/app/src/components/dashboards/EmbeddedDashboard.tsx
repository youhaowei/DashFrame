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

export function EmbeddedDashboard({ id, host }: { id: string; host: string }) {
  const query = useQuery({ query: api.app.getDashboard, args: { id } });
  const dashboard = query.status === "success" ? query.data : undefined;
  const [stale, setStale] = useState(false);
  const [revision, setRevision] = useState<number | null>(null);
  const ready = Boolean(dashboard);
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let running = false;
    let due = 0;
    async function refresh() {
      if (document.hidden || running) return;
      running = true;
      try {
        const response = await fetch(
          new URL("/api/embed/dashboards/" + id + "/refresh", host),
          { method: "POST", signal: controller.signal },
        );
        if (!response.ok) throw new Error("Refresh failed");
        const result = await response.json();
        if (controller.signal.aborted) return;
        setStale(false);
        setRevision((value) =>
          result.refreshed > 0 ? (value ?? 0) + 1 : (value ?? 0),
        );
      } catch {
        if (!controller.signal.aborted) {
          setStale(true);
          setRevision((value) => value ?? 0);
        }
      } finally {
        running = false;
        if (!controller.signal.aborted) {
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
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [ready, id, host]);
  let status = "This report is empty.";
  if (dashboard === undefined || (dashboard?.items.length && revision === null))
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
            {dashboard?.items.length && revision !== null ? (
              <DashboardGrid
                key={revision}
                dashboard={dashboard}
                isEditable={false}
              />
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
