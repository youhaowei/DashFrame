import type { InsightCanvasView } from "@/lib/insights/canvas-view";
import type { InsightFilter, InsightSort } from "@dashframe/types";
import { useEffect, type Dispatch, type SetStateAction } from "react";
import { create } from "zustand";

export interface WebMCPDashboardPageState {
  dashboardId: string;
  transientControlValues: Record<string, InsightFilter["value"]>;
  /** The kind of value each control takes, by control id. */
  controlTypes: Record<string, "text" | "number" | "date" | "boolean">;
  /** Turns the controls on screen; nothing is saved. */
  setTransientControlValues: Dispatch<
    SetStateAction<Map<string, InsightFilter["value"]>>
  >;
}

export interface WebMCPTablePageState {
  tableId: string;
  /** The column whose details are open. */
  selectedFieldId?: string;
}

export interface WebMCPInsightPageState {
  insightId: string;
  /** What the insight's canvas shows: its data, or one of its charts. */
  activeView?: InsightCanvasView;
  pendingFilters?: InsightFilter[];
  pendingSorts?: InsightSort[];
}

interface WebMCPPageState {
  dashboard: WebMCPDashboardPageState | null;
  insight: WebMCPInsightPageState | null;
  table: WebMCPTablePageState | null;
  setTable: (table: WebMCPTablePageState | null) => void;
  setDashboard: (dashboard: WebMCPDashboardPageState | null) => void;
  setInsight: (insight: WebMCPInsightPageState | null) => void;
  updateInsight: (
    insightId: string,
    updates: Partial<Omit<WebMCPInsightPageState, "insightId">>,
  ) => void;
  clearInsight: (insightId: string) => void;
}

/**
 * Live, page-owned state that cannot be reconstructed from persisted metadata.
 * WebMCP reads this store so an agent sees the same unsaved controls as the
 * human without moving those view-local values onto the server.
 */
export const useWebMCPPageStore = create<WebMCPPageState>((set) => ({
  dashboard: null,
  insight: null,
  table: null,
  setTable: (table) => set({ table }),
  setDashboard: (dashboard) => set({ dashboard }),
  setInsight: (insight) => set({ insight }),
  updateInsight: (insightId, updates) =>
    set((state) =>
      state.insight?.insightId === insightId
        ? { insight: { ...state.insight, ...updates } }
        : state,
    ),
  clearInsight: (insightId) =>
    set((state) =>
      state.insight?.insightId === insightId ? { insight: null } : state,
    ),
}));

/** Tells WebMCP which table and column the person is looking at. */
export function useWebMCPTable(
  shown: boolean,
  table: { id: string } | null,
  field: { id: string } | null,
): void {
  const setTable = useWebMCPPageStore((state) => state.setTable);
  const tableId = shown ? table?.id : undefined;
  const selectedFieldId = field?.id;
  useEffect(() => {
    if (!tableId) return;
    setTable({ tableId, selectedFieldId });
    return () => setTable(null);
  }, [selectedFieldId, setTable, tableId]);
}
