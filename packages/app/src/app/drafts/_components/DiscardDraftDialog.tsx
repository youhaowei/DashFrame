import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Alert,
  AlertDescription,
} from "@wystack/ui-react";
import { AlertCircleIcon } from "@wystack/ui-react/icons";

/** The steps of a draft, pinned by count and (when preview loaded) log signature. */
export interface DraftSteps {
  commandCount: number;
  logSignature?: string;
}

/** The draft's steps now; null once it is no longer waiting. */
type LiveSteps = { commandCount: number; logSignature?: string } | null;

/**
 * How the live draft differs from the one the dialog asked about: gone, moved
 * on, or not yet confirmed (its review is reloading); null when unchanged.
 */
function drift(
  seen: DraftSteps,
  live: LiveSteps,
): "gone" | "moved" | "unconfirmed" | null {
  if (live === null) return "gone";
  if (live.commandCount !== seen.commandCount) return "moved";
  if (seen.logSignature === undefined) return null;
  if (live.logSignature === undefined) return "unconfirmed";
  return live.logSignature === seen.logSignature ? null : "moved";
}

function movedMessage(seenCount: number, liveCount: number): string {
  if (liveCount === seenCount)
    return "The changes in this draft were revised while this dialog was open. Review them before discarding.";
  const changes = `${liveCount} ${liveCount === 1 ? "change" : "changes"}`;
  return `New changes arrived while this dialog was open (now ${changes}). Review them before discarding.`;
}

/**
 * Confirms discarding a draft. The steps the reviewer was asked about are
 * fixed when the dialog opens; if the live draft moves on (an agent appends,
 * removes or replaces a step) or disappears, the dialog says so and will not
 * discard what the reviewer has not seen.
 */
export function DiscardDraftDialog({
  seen,
  live,
  onCancel,
  onConfirm,
}: {
  /** The draft's steps when the dialog opened; null when closed. */
  seen: DraftSteps | null;
  /**
   * The draft's steps now; null once it is no longer waiting. A missing
   * signature means the live review is reloading: confirming waits for it.
   */
  live: LiveSteps;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const open = seen !== null;
  const state = seen === null ? null : drift(seen, live);
  const seenCount = seen?.commandCount ?? 0;
  let warning: string | null = null;
  if (state === "gone") warning = "This draft is no longer waiting for review.";
  if (state === "moved")
    warning = movedMessage(seenCount, live?.commandCount ?? 0);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Discard draft</DialogTitle>
          <DialogDescription>
            {seenCount === 1
              ? "Discard this change? Nothing in the draft has been published."
              : `Discard all ${seenCount} changes? Nothing in the draft has been published.`}
          </DialogDescription>
        </DialogHeader>
        {warning && (
          <Alert color="warning" className="isolate">
            <AlertCircleIcon aria-hidden />
            <AlertDescription className="text-neutral-fg">
              {warning}
            </AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button label="Cancel" variant="outline" onClick={onCancel} />
          <Button
            label="Discard draft"
            color="danger"
            disabled={state !== null}
            onClick={onConfirm}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
