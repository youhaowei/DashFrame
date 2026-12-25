import { queryStatus } from "@/data/query-status";
import { api } from "@dashframe/convex-backend/api";
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@wystack/ui-react";
import { AlertCircleIcon } from "@wystack/ui-react/icons";
import { useQuery_experimental as useQuery } from "convex/react";

const COMMENT_CLASS =
  "rounded-md bg-neutral-bg-subtle px-2.5 py-2 text-sm break-words whitespace-pre-wrap text-neutral-fg";

/**
 * Asks before publishing a draft whose reviewer is still waiting for changes,
 * or has written a comment that was never sent and would be lost.
 * Publishing stays possible, but it takes a second, deliberate choice.
 */
export function PublishSentBackDialog({
  draftId,
  sentBack,
  unsent,
  moved,
  onCancel,
  onConfirm,
}: {
  /** The draft to ask about; null when closed. */
  draftId: string | null;
  /** A comment on the draft is still unanswered. */
  sentBack: boolean;
  /** The comment still in the box; blank when there is none. */
  unsent: string;
  /** The draft or its comments changed since the dialog opened. */
  moved: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { data: feedback, isError } = queryStatus(
    useQuery({
      query: api.app.listDraftFeedback,
      args: draftId === null || !sentBack ? "skip" : { draftId },
    }),
  );
  const waiting = feedback?.filter((entry) => entry.reply === null) ?? [];
  const hasUnsent = unsent.trim() !== "";
  const onlyUnsent = hasUnsent && !sentBack;
  return (
    <Dialog
      open={draftId !== null}
      onOpenChange={(next) => !next && onCancel()}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {onlyUnsent
              ? "Publish without sending your comment?"
              : "Publish without your changes?"}
          </DialogTitle>
          <DialogDescription>
            {onlyUnsent
              ? "You wrote a comment but didn't send it. Publishing now uses the draft as it is and deletes the comment."
              : "You sent this draft back, and the agent hasn't answered yet. Publishing now uses the draft as it is."}
          </DialogDescription>
        </DialogHeader>
        {waiting.length > 0 && (
          <ul
            aria-label="Changes you asked for"
            className="max-h-48 space-y-1.5 overflow-y-auto"
          >
            {waiting.map((entry) => (
              <li key={entry.feedbackId} className={COMMENT_CLASS}>
                {entry.message}
              </li>
            ))}
          </ul>
        )}
        {hasUnsent && (
          <div className="space-y-1.5">
            {sentBack && (
              <p className="text-sm text-neutral-fg-subtle">
                You also wrote this but didn&apos;t send it. Publishing deletes
                it.
              </p>
            )}
            <p className={`max-h-48 overflow-y-auto ${COMMENT_CLASS}`}>
              {unsent}
            </p>
          </div>
        )}
        {isError && (
          <p role="alert" className="text-sm text-palette-danger">
            Couldn&apos;t load your comments. They are still unanswered.
          </p>
        )}
        {moved && (
          <Alert color="warning" className="isolate">
            <AlertCircleIcon aria-hidden />
            <AlertDescription className="text-neutral-fg">
              This draft changed while this dialog was open. Review it again
              before publishing.
            </AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button label="Keep reviewing" variant="outline" onClick={onCancel} />
          <Button
            label="Publish anyway"
            // The comments are what this asks about, so they show first.
            disabled={moved || (sentBack && !feedback && !isError)}
            onClick={onConfirm}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
