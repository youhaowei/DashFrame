import { create } from "zustand";

/**
 * What the reviewer typed in "What should change?" but has not sent, by draft.
 * It lives outside the box so that collapsing the pane or opening another
 * draft doesn't lose it, and so that Publish can ask about it first. Not
 * persisted: a reload starts with empty boxes.
 */
interface UnsentComments {
  byDraft: ReadonlyMap<string, string>;
  /** Drafts whose comment is on its way, so reopening one can't send it twice. */
  sending: ReadonlySet<string>;
  write: (draftId: string, message: string) => void;
  /**
   * Empties the box. With `sent`, only while it still holds that text, so a
   * send that finishes late never takes newer words with it.
   */
  clear: (draftId: string, sent?: string) => void;
  setSending: (draftId: string, sending: boolean) => void;
}

export const useUnsentComments = create<UnsentComments>()((set) => ({
  byDraft: new Map(),
  sending: new Set(),
  write: (draftId, message) =>
    set((state) => ({
      byDraft: new Map(state.byDraft).set(draftId, message),
    })),
  clear: (draftId, sent) =>
    set((state) => {
      if (sent !== undefined && state.byDraft.get(draftId) !== sent)
        return state;
      const byDraft = new Map(state.byDraft);
      byDraft.delete(draftId);
      return { byDraft };
    }),
  setSending: (draftId, isSending) =>
    set((state) => {
      const sending = new Set(state.sending);
      if (isSending) sending.add(draftId);
      else sending.delete(draftId);
      return { sending };
    }),
}));

/** The unsent comment on a draft; empty when there is none. */
export function useUnsentComment(draftId: string | null): string {
  return useUnsentComments((state) =>
    draftId === null ? "" : (state.byDraft.get(draftId) ?? ""),
  );
}
