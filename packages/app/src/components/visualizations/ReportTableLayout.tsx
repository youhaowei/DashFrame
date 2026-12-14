import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";

export const EmbedTableHeight = createContext<
  ((id: string, height: number) => void) | undefined
>(undefined);

export function ReportTableLayout({
  summary,
  children,
  tile,
}: {
  summary: ReactNode;
  children: ReactNode;
  tile?: boolean;
}) {
  const report = useContext(EmbedTableHeight);

  const totals = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const hasSummary = Boolean(summary);
  useLayoutEffect(() => {
    const top = totals.current;
    const body = detail.current;
    const content = body?.closest<HTMLElement>("[data-table-tile]");
    const widget = content?.closest<HTMLElement>("[data-dashframe-widget-id]");
    const id = widget?.dataset.dashframeWidgetId;
    if (!report || !content || !top || !body || !id) return;
    const observer = new ResizeObserver(() => {
      // Keep the measured title, controls, totals and footer.
      // Using the detail's minimum (not its stretched height) lets the grid shrink again.
      const surrounding = content.offsetHeight - body.offsetHeight;
      const minimum = Number.parseFloat(getComputedStyle(body).minHeight);
      report(id, surrounding + minimum);
    });
    observer.observe(top);
    observer.observe(content);
    observer.observe(body);
    return () => {
      observer.disconnect();
      report(id, 0);
    };
  }, [report, hasSummary]);
  return (
    <div
      className={
        tile
          ? "flex flex-auto flex-col"
          : "flex h-full min-h-0 flex-col overflow-y-auto"
      }
    >
      {hasSummary && (
        <div ref={totals} className="shrink-0">
          {summary}
        </div>
      )}
      <div
        ref={detail}
        className={
          tile && !hasSummary
            ? "relative min-h-0 flex-1"
            : "relative min-h-40 flex-1 shrink-0"
        }
      >
        <div data-table-detail className="absolute inset-0">
          {children}
        </div>
      </div>
    </div>
  );
}
