import { useMutation } from "convex/react";
import { computeItemOverrides } from "@/lib/dashboards/controls";
import {
  arrangeByKeyboard,
  type ArrangeKey,
} from "@/lib/dashboards/keyboard-arrange";
import { api } from "@dashframe/convex-backend/api";
import type {
  Dashboard,
  DashboardItemOverrides,
  InsightFilter,
} from "@dashframe/types";
import { cmd } from "@dashframe/types";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Responsive, WidthProvider, type Layout } from "react-grid-layout";
import { toast } from "sonner";
import { EmbedTableHeight } from "../visualizations/ReportTableLayout";
import { DashboardItem } from "./DashboardItem";

const rowHeight = 60;
const gap = 16;
const ResponsiveGridLayout = WidthProvider(Responsive);

/**
 * Breakpoints on the grid's own width, not the window's. A report pane at a
 * 1280px laptop window is about 960px wide and must keep the author's
 * 12-column layout; narrower panes halve it, then stack.
 */
export const REPORT_GRID_BREAKPOINTS = { lg: 880, md: 560, sm: 0 } as const;
export const REPORT_GRID_COLS = { lg: 12, md: 6, sm: 1 } as const;

type GridItem = Pick<
  Dashboard["items"][number],
  "id" | "x" | "y" | "width" | "height"
>;

/**
 * The author's 12-column layout and its narrower projections. The 6-column
 * projection halves each tile's span with the same rounding on both edges,
 * so tiles side by side stay side by side and never overlap; the single
 * column stacks tiles in reading order.
 */
export function projectReportLayouts(items: readonly GridItem[]) {
  const lg = items.map((item) => ({
    i: item.id,
    x: item.x,
    y: item.y,
    w: item.width,
    h: item.height,
    minW: 2,
    minH: 2,
  }));
  const md = lg.map((item) => {
    const x = Math.round(item.x / 2);
    const end = Math.round((item.x + item.w) / 2);
    return { ...item, x, w: Math.max(1, end - x), minW: 1 };
  });
  let y = 0;
  const sm = [...lg]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((item) => {
      const stacked = { ...item, x: 0, y, w: 1, minW: 1 };
      y += item.h;
      return stacked;
    });
  return { lg, md, sm };
}

interface DashboardGridProps {
  dashboard: Dashboard;
  isEditable: boolean;
  embedded?: boolean;
  /**
   * View-local transient values for controls (from the viewer's session).
   * These are layered on top of saved `control.defaultValue` without mutating
   * the saved dashboard.  Absent → use saved defaults only.
   */
  controlTransientValues?: Map<string, InsightFilter["value"]>;
  /** Opens a tile's chart for editing, as a tab in the report. */
  onEditChart?: (visualizationId: string) => void;
}

export function DashboardGrid({
  dashboard,
  isEditable,
  embedded = false,
  controlTransientValues,
  onEditChart,
}: DashboardGridProps) {
  // Destructure the stable `mutateAsync` — the `useMutation` result object is a
  // fresh reference every render, so depending on it would defeat the
  // `onLayoutChange` memoization. `mutateAsync` is referentially stable.
  const commitBatch = useMutation(api.app.commitBatch);
  const [activeBreakpoint, setActiveBreakpoint] = useState("lg");

  // Only the embed may expand beyond the author's saved grid. Project the
  // extra rows before stacking so following tiles and the frame move together.
  const [minimumRows, setMinimumRows] = useState<Record<string, number>>({});
  const reportHeight = useCallback((id: string, pixels: number) => {
    const rows = pixels ? Math.ceil((pixels + gap) / (rowHeight + gap)) : 0;
    setMinimumRows((previous) =>
      (previous[id] ?? 0) === rows ? previous : { ...previous, [id]: rows },
    );
  }, []);
  const layouts = useMemo(
    () =>
      projectReportLayouts(
        embedded
          ? dashboard.items.map((item) => ({
              ...item,
              height: Math.max(item.height, minimumRows[item.id] ?? 0),
            }))
          : dashboard.items,
      ),
    [dashboard.items, embedded, minimumRows],
  );
  // Track the latest submitted canonical layout so rapid keyboard moves and
  // resizes build on each other before the Convex subscription catches up.
  const pendingLayoutRef = useRef<{
    dashboardId: string;
    layout: Layout[];
  } | null>(null);
  const pendingMutationsRef = useRef(0);

  useEffect(() => {
    if (
      pendingLayoutRef.current?.dashboardId !== dashboard.id ||
      pendingMutationsRef.current === 0
    ) {
      pendingLayoutRef.current = null;
    }
  }, [dashboard.id, dashboard.items]);

  // The author's layout is edited only at full width; narrower projections
  // are read-only, so they offer no drag or resize affordance.
  const canArrange = isEditable && activeBreakpoint === "lg";

  const persistCanonicalLayout = useCallback(
    (currentLayout: Layout[]) => {
      if (!isEditable || activeBreakpoint !== "lg") return;
      const previousLayout =
        pendingLayoutRef.current?.dashboardId === dashboard.id
          ? pendingLayoutRef.current.layout
          : layouts.lg;
      const prevById = new Map(previousLayout.map((item) => [item.i, item]));
      const layoutById = new Map(currentLayout.map((item) => [item.i, item]));
      const commands = dashboard.items.flatMap((item) => {
        const layoutItem = layoutById.get(item.id);
        if (!layoutItem) return [];
        const prev = prevById.get(item.id);
        const prevX = prev?.x ?? item.x;
        const prevY = prev?.y ?? item.y;
        const prevW = prev?.w ?? item.width;
        const prevH = prev?.h ?? item.height;
        if (
          prevX === layoutItem.x &&
          prevY === layoutItem.y &&
          prevW === layoutItem.w &&
          prevH === layoutItem.h
        ) {
          return [];
        }
        return [
          cmd("UpdateDashboardItem", {
            dashboardId: dashboard.id,
            itemId: item.id,
            updates: {
              x: layoutItem.x,
              y: layoutItem.y,
              width: layoutItem.w,
              height: layoutItem.h,
            },
          }),
        ];
      });
      if (commands.length > 0) {
        pendingLayoutRef.current = {
          dashboardId: dashboard.id,
          layout: currentLayout,
        };
        pendingMutationsRef.current += 1;
        commitBatch({ commands }).then(
          () => {
            pendingMutationsRef.current = Math.max(
              0,
              pendingMutationsRef.current - 1,
            );
          },
          (error: unknown) => {
            pendingMutationsRef.current = Math.max(
              0,
              pendingMutationsRef.current - 1,
            );
            if (pendingMutationsRef.current === 0) {
              pendingLayoutRef.current = null;
            }
            console.error("Failed to save dashboard layout:", error);
            toast.error("Failed to save dashboard layout");
          },
        );
      }
    },
    [
      activeBreakpoint,
      commitBatch,
      dashboard.id,
      dashboard.items,
      isEditable,
      layouts.lg,
    ],
  );

  const arrangeByKey = useCallback(
    (itemId: string, key: ArrangeKey, resize: boolean) => {
      const baseLayout =
        pendingLayoutRef.current?.dashboardId === dashboard.id
          ? pendingLayoutRef.current.layout
          : layouts.lg;
      const next = arrangeByKeyboard(
        baseLayout,
        itemId,
        key,
        resize,
        REPORT_GRID_COLS.lg,
      );
      if (next) persistCanonicalLayout(next);
    },
    [dashboard.id, layouts.lg, persistCanonicalLayout],
  );

  // Pre-compute effective overrides for every item.  Merges the item's own
  // saved overrides with any active dashboard controls.  Controls that target
  // an item replace the cell's filter for their field (binding = delegation).
  // This is a stable derived value; re-computed whenever controls or transient
  // values change.
  const effectiveOverridesMap = useMemo<
    Map<string, DashboardItemOverrides | undefined>
  >(() => {
    const controls = dashboard.controls ?? [];
    const map = new Map<string, DashboardItemOverrides | undefined>();
    for (const item of dashboard.items) {
      let effective: DashboardItemOverrides | undefined;
      if (controls.length > 0) {
        effective = computeItemOverrides(
          item,
          controls,
          controlTransientValues,
        );
      } else {
        effective = item.overrides;
      }
      map.set(item.id, effective);
    }
    return map;
  }, [dashboard.controls, dashboard.items, controlTransientValues]);

  return (
    <EmbedTableHeight.Provider value={embedded ? reportHeight : undefined}>
      {isEditable && !canArrange && (
        <p className="px-2.5 pt-1 text-xs text-neutral-fg-subtle">
          Widen the window to move or resize items.
        </p>
      )}
      <ResponsiveGridLayout
        layouts={layouts}
        breakpoints={REPORT_GRID_BREAKPOINTS}
        cols={REPORT_GRID_COLS}
        rowHeight={rowHeight}
        isDraggable={canArrange}
        isResizable={canArrange}
        draggableHandle=".grid-drag-handle"
        onBreakpointChange={setActiveBreakpoint}
        onDragStop={persistCanonicalLayout}
        onResizeStop={persistCanonicalLayout}
        margin={[gap, gap]}
        resizeHandle={
          canArrange ? (
            // Tucked inside the tile's rounded corner.
            <div className="absolute right-0.5 bottom-0.5 z-30 flex h-4 w-4 cursor-se-resize items-end justify-end p-0.5 text-neutral-fg-subtle">
              <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
                <path
                  d="M7 1v6H1"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          ) : undefined
        }
      >
        {dashboard.items.map((item) => (
          <div key={item.id}>
            <DashboardItem
              item={item}
              dashboardId={dashboard.id}
              isEditable={isEditable}
              effectiveOverrides={effectiveOverridesMap.get(item.id)}
              controls={dashboard.controls ?? []}
              dashboardItems={dashboard.items}
              // An embed's readers cannot act on it, and see a finished report.
              outdatedChartIds={
                embedded
                  ? undefined
                  : dashboard.outdatedNotes?.find(
                      (note) => note.noteId === item.id,
                    )?.chartItemIds
              }
              onEditChart={onEditChart}
              canArrange={canArrange}
              onArrangeByKey={canArrange ? arrangeByKey : undefined}
            />
          </div>
        ))}
      </ResponsiveGridLayout>
    </EmbedTableHeight.Provider>
  );
}
