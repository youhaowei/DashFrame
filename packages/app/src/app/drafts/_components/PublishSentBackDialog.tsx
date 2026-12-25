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

/**
 * Asks before publishing a draft whose reviewer is still waiting for changes.
 * Publishing stays possible, but it takes a second, deliberate choice.
 */
export function PublishSentBackDialog({
  draftId,
  moved,
  onCancel,
  onConfirm,
}: {
  /** The draft to ask about; null when closed. */
  draftId: string | null;
  /** The draft or its comments changed since the dialog opened. */
  moved: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { data: feedback, isError } = queryStatus(
    useQuery({
      query: api.app.listDraftFeedback,
      args: draftId === null ? "skip" : { draftId },
    }),
  );
  const waiting = feedback?.filter((entry) => entry.reply === null) ?? [];
  return (
    <Dialog
      open={draftId !== null}
      onOpenChange={(next) => !next && onCancel()}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Publish without your changes?</DialogTitle>
          <DialogDescription>
            You sent this draft back, and the agent hasn&apos;t answered yet.
            Publishing now uses the draft as it is.
          </DialogDescription>
        </DialogHeader>
        {waiting.length > 0 && (
          <ul
            aria-label="Changes you asked for"
            className="max-h-48 space-y-1.5 overflow-y-auto"
          >
            {waiting.map((entry) => (
              <li
                key={entry.feedbackId}
                className="rounded-md bg-neutral-bg-subtle px-2.5 py-2 text-sm break-words whitespace-pre-wrap text-neutral-fg"
              >
                {entry.message}
              </li>
            ))}
          </ul>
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
            label="Publish anyway" // The comments are what this asks about, so they show first.
            disabled={moved || (!feedback && !isError)}
            onClick={onConfirm}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
