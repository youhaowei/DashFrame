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
import {
  publicationTitle,
  undoImpact,
  type Publication,
  type UndoReview,
} from "./publish-copy";

/**
 * Says what undoing a publish does to work done since, before anything is
 * changed. The review stays live, so an edit made while this is open shows up
 * here, and the undo runs only as it was last shown.
 */
export function UndoPublishDialog({
  entry,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  entry: Publication;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (review: UndoReview) => void;
}) {
  const { data: review, isError } = queryStatus(
    useQuery({
      query: api.publications.reviewUndo,
      args: { publicationId: entry.publicationId },
    }),
  );
  const impact = review ? undoImpact(review) : [];
  const blocked = !!review?.blocked;
  const restoring = entry.action === "undo";
  const heading = restoring ? "Put this publish back?" : "Undo this publish?";
  const failure =
    error ??
    (isError && !busy
      ? "Couldn't check what this undo changes. Close this and try again."
      : null);
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {blocked ? "This can't be undone" : heading}
          </DialogTitle>
          <DialogDescription>{publicationTitle(entry)}</DialogDescription>
        </DialogHeader>
        {failure && (
          <Alert color="warning" className="isolate">
            <AlertCircleIcon aria-hidden />
            <AlertDescription className="text-neutral-fg">
              {failure}
            </AlertDescription>
          </Alert>
        )}
        {impact.length > 0 && (
          <ul
            aria-label="What happens"
            className="max-h-72 space-y-2 overflow-y-auto text-sm text-neutral-fg"
          >
            {impact.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button
            label={blocked ? "Close" : "Cancel"}
            variant="outline"
            disabled={busy}
            onClick={onCancel}
          />
          {!blocked && (
            <Button
              label={restoring ? "Put back" : "Undo publish"}
              color="danger"
              loading={busy}
              disabled={!review || busy}
              onClick={() => review && onConfirm(review)}
            />
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
