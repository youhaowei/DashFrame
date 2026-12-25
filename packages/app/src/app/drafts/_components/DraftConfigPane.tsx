import type { PreviewDiff } from "@dashframe/types";
import { OverlayScrollArea, WorkbenchPaneHeader } from "@dashframe/ui";
import { cn } from "@wystack/ui-react";
import type { ReactNode } from "react";
import {
  affectedArtifacts,
  draftStatus,
  type DraftReview,
  type DraftSummary,
} from "./draft-review";
import { DraftFeedback } from "./DraftFeedback";

const DATE_TIME = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function formatTime(value: string | null): string | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : DATE_TIME.format(ms);
}

/** A label above its value, as every pane control reads. */
function Setting({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <dt className="text-[11px] text-neutral-fg-subtle">{label}</dt>
      <dd className="min-w-0 text-xs break-words text-neutral-fg">
        {children}
      </dd>
    </div>
  );
}

/**
 * The channel the draft arrived through, in the reader's words; it does not
 * name who drove it.
 * - `user`: an agent using the page's WebMCP tools, the only app code that
 *   opens drafts, or an older local draft written before channel tagging.
 * - `host`: host API or MCP (unauthenticated loopback or primary host token).
 * - `service`: authenticated MCP / API client (access key or OAuth grant).
 */
const ORIGIN_COPY: Record<DraftSummary["createdBy"], string> = {
  user: "In your browser",
  host: "Through an app connected to DashFrame",
  service: "Through an app you gave access to",
};

export interface DraftConfigPaneProps {
  draft: DraftSummary;
  /** Undefined while the review loads; the list facts show meanwhile. */
  review: DraftReview | undefined;
}

/**
 * The left pane of a draft: where it came from, what it touches, and whether
 * it can publish. Only facts that change the decision to publish are shown.
 */
export function DraftConfigPane({ draft, review }: DraftConfigPaneProps) {
  const status = review ? draftStatus(review, draft.openFeedbackCount) : null;
  const created = formatTime(draft.createdAt);
  const updated = formatTime(draft.updatedAt);
  const affected = review
    ? affectedArtifacts(review.diff as PreviewDiff).length
    : 0;

  return (
    <div className="flex h-full flex-col bg-neutral-bg text-xs">
      <WorkbenchPaneHeader title="Draft">{null}</WorkbenchPaneHeader>
      <OverlayScrollArea className="min-h-0 flex-1">
        <dl className="space-y-4 px-3.5 pb-4">
          {draft.intent && (
            <Setting label="What it's for">{draft.intent}</Setting>
          )}

          {status && (
            <Setting label="Status">
              <span
                className={cn(
                  status.tone === "ready"
                    ? "text-palette-success"
                    : "text-palette-warning",
                )}
              >
                {status.label}
              </span>
            </Setting>
          )}

          <Setting label="Made by">
            {draft.agent ?? "An agent that gave no name"}
            <span className="block text-neutral-fg-subtle">
              {ORIGIN_COPY[draft.createdBy]}
            </span>
          </Setting>

          {created && (
            <Setting label="Created">
              {created}
              {updated && updated !== created && (
                <span className="block text-neutral-fg-subtle">
                  Updated {updated}
                </span>
              )}
            </Setting>
          )}

          {/* The header counts the changes; the steps behind them are what
              the inspector lists and removes. */}
          <Setting label="Steps">
            <span className="tabular-nums">
              {`${draft.commandCount} step${draft.commandCount === 1 ? "" : "s"}`}
            </span>
          </Setting>

          {affected > 0 && (
            <Setting label="Also affected">
              {affected} item{affected === 1 ? "" : "s"}
            </Setting>
          )}
        </dl>
        {/* Remount per draft so a failed or running send never shows on another. */}
        <DraftFeedback key={draft.draftId} draftId={draft.draftId} />
      </OverlayScrollArea>
    </div>
  );
}
