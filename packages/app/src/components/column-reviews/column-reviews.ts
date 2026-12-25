import { queryStatus } from "@/data/query-status";
import { api } from "@dashframe/convex-backend/api";
import { useQuery_experimental as useQuery } from "convex/react";
import { create } from "zustand";

/** Whether the review dialog is open, and the table it should show first. */
export const useColumnReviewDialog = create<{
  open: boolean;
  tableId?: string;
  review: (tableId?: string) => void;
  close: () => void;
}>((set) => ({
  open: false,
  review: (tableId) => set({ open: true, tableId }),
  close: () => set({ open: false, tableId: undefined }),
}));

/** Columns agents asked to read, one entry per table; undefined while loading. */
export function useWaitingColumnReviews() {
  return queryStatus(
    useQuery({ query: api.columnReviews.listWaiting, args: {} }),
  ).data;
}
