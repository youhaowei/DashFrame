import type { TableUpdatePlan } from "@/lib/table-update";
import { create } from "zustand";

export interface TableUpdateRequest {
  fileName: string;
  /** One entry per table the file would update. */
  plans: TableUpdatePlan[];
  /**
   * The file matched a table by its columns, not its name, so it may be
   * meant as a table of its own.
   */
  canAddAsNew: boolean;
}

export type TableUpdateAnswer =
  | { kind: "add" }
  /** Ids of the fields agents may go on reading. */
  | { kind: "update"; keepCleared: ReadonlySet<string> };

/** One question at a time: how a file's rows go into a table that exists. */
export const useTableUpdateStore = create<{
  request: TableUpdateRequest | null;
  resolve: (answer: TableUpdateAnswer | null) => void;
  /** Resolves `null` when the person cancels. */
  ask: (request: TableUpdateRequest) => Promise<TableUpdateAnswer | null>;
  answer: (answer: TableUpdateAnswer | null) => void;
}>((set, get) => ({
  request: null,
  resolve: () => {},
  ask: (request) => {
    get().answer(null);
    return new Promise((resolve) => {
      set({ request, resolve });
    });
  },
  answer: (answer) => {
    get().resolve(answer);
    set({ request: null, resolve: () => {} });
  },
}));
