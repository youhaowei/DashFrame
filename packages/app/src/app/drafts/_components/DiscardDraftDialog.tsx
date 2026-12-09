import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@wystack/ui-react";

/**
 * Confirms discarding a draft. The steps the reviewer was asked about are
 * fixed when the dialog opens; if the live draft moves on (an agent appends a
 * step) or disappears, the dialog says so and will not discard what the
 * reviewer has not seen.
 */
export function DiscardDraftDialog({
  seenCount,
  liveCount,
  onCancel,
  onConfirm,
}: {
  /** The draft's step count when the dialog opened; null when closed. */
  seenCount: number | null;
  /** The draft's step count now; null once it is no longer waiting. */
  liveCount: number | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const open = seenCount !== null;
  const gone = open && liveCount === null;
  const moved = open && !gone && liveCount !== seenCount;
  const liveChanges = `${liveCount} ${liveCount === 1 ? "change" : "changes"}`;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Discard draft</DialogTitle>
          <DialogDescription>
            {seenCount === 1
              ? "Discard this change? Nothing in the draft has been published."
              : `Discard all ${seenCount ?? 0} changes? Nothing in the draft has been published.`}
          </DialogDescription>
        </DialogHeader>
        {(gone || moved) && (
          <p
            role="alert"
            className="rounded-md bg-palette-warning/10 p-3 text-sm text-neutral-fg"
          >
            {gone
              ? "This draft is no longer waiting for review."
              : `New changes arrived while this dialog was open (now ${liveChanges}). Review them before discarding.`}
          </p>
        )}
        <DialogFooter>
          <Button label="Cancel" variant="outline" onClick={onCancel} />
          <Button
            label="Discard draft"
            color="danger"
            disabled={gone || moved}
            onClick={onConfirm}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
