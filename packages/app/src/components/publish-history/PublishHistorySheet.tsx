import { api } from "@dashframe/convex-backend/api";
import {
  Button,
  LoadingState,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@wystack/ui-react";
import { useConvex, useMutation, usePaginatedQuery } from "convex/react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { UndoPublishDialog } from "./UndoPublishDialog";
import {
  publicationAuthor,
  publicationChanges,
  publicationTitle,
  undoErrorCopy,
  undoImpact,
  type Publication,
  type UndoReview,
} from "./publish-copy";

const PAGE = 20;
const SHOWN_CHANGES = 4;
const DATE_TIME = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/**
 * Every publish, newest first: who made it, when, why, and what it changed,
 * each with its own undo. With a dashboard, only the publishes that changed
 * something it shows.
 */
export function PublishHistorySheet({
  open,
  onOpenChange,
  dashboardId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dashboardId?: string;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="space-y-1 px-5 pt-5 pb-3 text-left">
          <SheetTitle className="text-[15px]">Publish history</SheetTitle>
          <SheetDescription className="text-xs">
            {dashboardId
              ? "Published drafts that changed what this dashboard shows."
              : "Every draft published in this project."}
          </SheetDescription>
        </SheetHeader>
        {open && <PublishHistory dashboardId={dashboardId} />}
      </SheetContent>
    </Sheet>
  );
}

function PublishHistory({ dashboardId }: { dashboardId?: string }) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.publications.listPublications,
    dashboardId ? { dashboardId } : {},
    { initialNumItems: PAGE },
  );
  const convex = useConvex();
  const undoPublication = useMutation(api.publications.undoPublication);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [asking, setAsking] = useState<Publication | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Admits one undo at a time, before a render can disable the buttons.
  const inFlight = useRef(false);

  const once = async (entry: Publication, run: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusyId(entry.publicationId);
    setError(null);
    try {
      await run();
    } catch (failure) {
      const message = undoErrorCopy(failure);
      if (asking) setError(message);
      else toast.error("Couldn't undo the publish", { description: message });
    } finally {
      inFlight.current = false;
      setBusyId(null);
    }
  };
  const apply = async (entry: Publication, review: UndoReview) => {
    await undoPublication({
      publicationId: review.publicationId,
      expectedSignature: review.signature,
    });
    setAsking(null);
    toast.success(
      entry.action === "undo" ? "Publish put back" : "Publish undone",
    );
  };
  // Nothing changed since: one click undoes it, and the undo can be undone.
  const start = (entry: Publication) =>
    once(entry, async () => {
      const review = await convex.query(api.publications.reviewUndo, {
        publicationId: entry.publicationId,
      });
      if (undoImpact(review).length) setAsking(entry);
      else await apply(entry, review);
    });

  if (status === "LoadingFirstPage")
    return <LoadingState title="Loading publishes…" className="flex-1" />;
  if (!results.length)
    return (
      <p className="px-5 py-4 text-sm text-neutral-fg-subtle">
        {dashboardId
          ? "No published draft has changed this dashboard yet."
          : "No drafts have been published yet."}
      </p>
    );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
      <ol className="divide-y divide-neutral-border-subtle">
        {results.map((entry) => (
          <PublicationEntry
            key={entry.publicationId}
            entry={entry}
            busy={busyId === entry.publicationId}
            disabled={busyId !== null}
            onUndo={() => void start(entry)}
          />
        ))}
      </ol>
      {status !== "Exhausted" && (
        <Button
          variant="ghost"
          size="sm"
          label="Show older"
          loading={status === "LoadingMore"}
          onClick={() => loadMore(PAGE)}
        />
      )}
      {asking && (
        <UndoPublishDialog
          entry={asking}
          busy={busyId !== null}
          error={error}
          onCancel={() => {
            setAsking(null);
            setError(null);
          }}
          onConfirm={(review) => void once(asking, () => apply(asking, review))}
        />
      )}
    </div>
  );
}

function PublicationEntry({
  entry,
  busy,
  disabled,
  onUndo,
}: {
  entry: Publication;
  busy: boolean;
  disabled: boolean;
  onUndo: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const title = publicationTitle(entry),
    changes = publicationChanges(entry),
    shown = expanded ? changes : changes.slice(0, SHOWN_CHANGES),
    action = entry.action === "undo" ? "Put back" : "Undo",
    canUndo = entry.undoneAt === undefined && entry.action !== "restore";
  return (
    <li className="space-y-1.5 py-3.5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-semibold break-words text-neutral-fg">
            {title}
          </h3>
          <p className="text-xs text-neutral-fg-subtle">
            {publicationAuthor(entry)} · {DATE_TIME.format(entry.publishedAt)}
          </p>
        </div>
        {canUndo && (
          <Button
            variant="outline"
            size="sm"
            label={action}
            aria-label={`${action}: ${title}`}
            loading={busy}
            disabled={disabled}
            onClick={onUndo}
          />
        )}
      </div>
      {entry.action === "publish" && entry.undoneAt !== undefined && (
        <p className="text-xs text-neutral-fg-subtle">
          Undone {DATE_TIME.format(entry.undoneAt)}
        </p>
      )}
      {/* An undo's own changes are its original's, reversed. */}
      {entry.action === "publish" && (
        <ul aria-label="What changed" className="space-y-1 text-xs">
          {shown.map((change) => (
            <li key={change.key} className="break-words text-neutral-fg">
              {change.text}
              {change.steps.length > 0 && (
                <span className="block text-neutral-fg-subtle">
                  {change.steps.join(" · ")}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {entry.action === "publish" && changes.length > shown.length && (
        <Button
          variant="ghost"
          size="sm"
          label={`Show ${changes.length - shown.length} more`}
          onClick={() => setExpanded(true)}
        />
      )}
    </li>
  );
}
