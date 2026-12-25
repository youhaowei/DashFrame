import { ConnectAgentButton } from "@/components/connect-agent/ConnectAgentDialog";
import { AppLayout } from "@/components/layouts/AppLayout";
import { useAppBreadcrumbs } from "@/components/shell/app-breadcrumbs";
import { useTopBarTabs } from "@/components/shell/topbar-tabs";
import {
  DRAFT_DRIFT_DESCRIPTION,
  draftLifecycleErrorDescription,
  isDriftError,
} from "@/components/preview-diff/user-facing-errors";
import {
  Workbench,
  WorkbenchPaneToggle,
  useWorkbenchPanes,
} from "@/components/workbench/Workbench";
import { PublishHistorySheet } from "@/components/publish-history/PublishHistorySheet";
import { queryStatus } from "@/data/query-status";
import type { PreviewDiff } from "@dashframe/types";
import { getConvexClient } from "@/data/runtime";
import { api } from "@dashframe/convex-backend/api";
import { useNavigate } from "@tanstack/react-router";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  LoadingState,
} from "@wystack/ui-react";
import {
  CheckIcon,
  DeleteIcon,
  FileIcon,
  MoreIcon,
} from "@wystack/ui-react/icons";
import { useQuery_experimental as useQuery, useMutation } from "convex/react";
import { HistoryIcon } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { ChangeInspector } from "./ChangeInspector";
import { DraftConflicts, type ConflictChoice } from "./DraftConflicts";
import { ChangeResult, hasResult } from "./ChangeResult";
import { DiscardDraftDialog, type DraftSteps } from "./DiscardDraftDialog";
import { useClosedDraftTabs } from "./closed-draft-tabs";
import { artifactNames, useDraftArtifacts } from "./draft-artifacts";
import { DraftChangeList } from "./DraftChangeList";
import { DraftConfigPane } from "./DraftConfigPane";
import { OpenChartButton } from "./OpenChartButton";
import { PublishSentBackDialog } from "./PublishSentBackDialog";
import {
  draftChangeSummary,
  draftChanges,
  draftLabels,
  mostRecentDraft,
  publishedDashboard,
  sortDrafts,
  type DraftReview,
  type DraftSummary,
} from "./draft-review";
import { useUnsentComment, useUnsentComments } from "./unsent-comments";

const DRAFT_PANEL_ID = "draft-review-panel";
const NO_DRAFTS: DraftSummary[] = [];

type RevisionOp =
  | { type: "removeCommand"; commandIndex: number }
  | {
      type: "bindOperand";
      commandIndex: number;
      jsonPath: string;
      value: string;
    };

interface DraftsPageContentProps {
  /** The open draft tab from the URL; the most recent draft when absent. */
  draftId: string | null;
}

const DRAFTS_TRAIL = [{ label: "Drafts" }];

/** The draft as the reviewer saw it when they asked to discard it. */
interface DiscardSnapshot extends DraftSteps {
  draftId: string;
}

/** The draft as the reviewer saw it when they asked to publish it. */
interface PublishSnapshot {
  draftId: string;
  logSignature: string;
  /** Whether a comment was waiting for an answer. */
  sentBack: boolean;
}

/**
 * Whether what the Publish dialog asked about no longer holds: the draft has
 * other steps, or its author has answered.
 */
function publishMoved(
  asked: PublishSnapshot | null,
  review: DraftReview | undefined,
  draft: DraftSummary,
): boolean {
  if (!asked) return false;
  return (
    review?.draftId !== asked.draftId ||
    review.logSignature !== asked.logSignature ||
    (asked.sentBack && draft.openFeedbackCount === 0)
  );
}

/** Whether the draft the Publish dialog asks about has an unanswered comment. */
function publishSentBack(
  asked: PublishSnapshot | null,
  draft: DraftSummary,
): boolean {
  // The asked draft closed elsewhere and another one took its place.
  if (asked && asked.draftId !== draft.draftId) return asked.sentBack;
  return draft.openFeedbackCount > 0;
}

/**
 * The guards that make the server refuse a discard of steps not yet seen:
 * the count catches appended steps, the signature a step replaced by another.
 */
function discardArgs({ draftId, commandCount, logSignature }: DiscardSnapshot) {
  return {
    draftId,
    expectedCommandCount: commandCount,
    ...(logSignature !== undefined
      ? { expectedLogSignature: logSignature }
      : {}),
  };
}

function lifecycleMessage(error: unknown): string {
  return isDriftError(error)
    ? DRAFT_DRIFT_DESCRIPTION
    : draftLifecycleErrorDescription(error);
}

function CentreMessage({
  title,
  line,
  action,
  role,
}: {
  title: string;
  line: string;
  action?: ReactNode;
  role?: "alert";
}) {
  return (
    <div
      role={role}
      className="flex h-full flex-col items-center justify-center gap-1 p-6 text-center"
    >
      <h2 className="text-base font-semibold text-neutral-fg">{title}</h2>
      <p className="text-sm text-neutral-fg-subtle">{line}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

function CentreLoading({ label }: { label: string }) {
  return <LoadingState title={label} className="h-full" />;
}

/**
 * Drafts page: every draft waiting for review as a top-bar tab, the open
 * draft's origin and scope on the left, its changes in the centre, and the
 * selected change's inspector on the right.
 */
export default function DraftsPageContent({ draftId }: DraftsPageContentProps) {
  const navigate = useNavigate();
  const {
    data: loadedDrafts,
    isLoading: isLoadingDrafts,
    isError: isDraftsError,
  } = queryStatus(useQuery({ query: api.app.listDrafts, args: {} }));
  // Drafts this page published or discarded. The subscription can list one
  // for a moment after its mutation returns (or for as long as the
  // connection is down); skipping them keeps a finished draft from being
  // chosen, and pinned back into the URL, as the next draft.
  const [finished, setFinished] = useState<ReadonlySet<string>>(new Set());
  const drafts = sortDrafts(loadedDrafts ?? NO_DRAFTS).filter(
    (draft) => !finished.has(draft.draftId),
  );
  const closed = useClosedDraftTabs((state) => state.closed);
  const closeTab = useClosedDraftTabs((state) => state.close);
  const reopenAll = useClosedDraftTabs((state) => state.reopenAll);

  // The draft in the URL is always open; without one, the most recent open
  // draft is. A stale id (published or discarded elsewhere) falls back too.
  const openDrafts = drafts.filter(
    (draft) => !closed.has(draft.draftId) || draft.draftId === draftId,
  );
  const selectedDraft =
    drafts.find((draft) => draft.draftId === draftId) ??
    mostRecentDraft(openDrafts) ??
    null;

  const {
    data: loadedReview,
    isLoading: isLoadingReview,
    isError: isReviewError,
  } = queryStatus(
    useQuery({
      query: api.app.draftPublishReview,
      args: selectedDraft ? { draftId: selectedDraft.draftId } : "skip",
    }),
  );
  // A review for the previous tab never shows under the next one.
  const review =
    loadedReview && loadedReview.draftId === selectedDraft?.draftId
      ? (loadedReview as DraftReview)
      : undefined;

  const publish = useMutation(api.app.publishDraft);
  const discard = useMutation(api.app.discardDraft);
  const revise = useMutation(api.app.reviseDraft);
  const resolveConflicts = useMutation(api.app.resolveDraftConflicts);
  const [busy, setBusy] = useState<"publish" | "discard" | "revise" | null>(
    null,
  );
  // `busy` disables the buttons only after a render; a second click or Enter
  // in the same frame would still fire. This ref admits one publish or
  // discard at a time, synchronously.
  const lifecycleInFlight = useRef(false);
  // The draft the open Discard dialog asks about, as the reviewer saw it.
  const [discarding, setDiscarding] = useState<DiscardSnapshot | null>(null);
  // The sent-back draft the open Publish dialog asks about, as reviewed.
  const [confirmingPublish, setConfirmingPublish] =
    useState<PublishSnapshot | null>(null);
  // What the reviewer typed and has not sent: for the draft the dialog asks
  // about, even if that draft closed elsewhere, otherwise for the open one.
  const unsent = useUnsentComment(
    confirmingPublish?.draftId ?? selectedDraft?.draftId ?? null,
  );
  const clearUnsent = useUnsentComments((state) => state.clear);
  // Set once this page is on its way to the published dashboard. Until it
  // unmounts, pinning the next draft into the URL would take that back.
  const leaving = useRef(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Selections and errors belong to the draft they were made on.
  const [selection, setSelection] = useState({ draftId: "", key: "" });
  const [reviewError, setReviewError] = useState({
    draftId: "",
    message: "",
  });

  const changes = review ? draftChanges(review) : [];
  const artifacts = useDraftArtifacts(review?.draftId ?? null);
  const names = artifactNames(artifacts);
  const selectedChange =
    selection.draftId === selectedDraft?.draftId
      ? (changes.find((change) => change.key === selection.key) ?? null)
      : null;
  const shownReviewError =
    reviewError.draftId === selectedDraft?.draftId && reviewError.message
      ? reviewError.message
      : null;

  const {
    leftOpen,
    rightOpen,
    setLeftOpen,
    setRightOpen,
    toggleLeft,
    toggleRight,
  } = useWorkbenchPanes("draft");

  const selectDraft = (id: string) =>
    navigate({
      to: "/drafts/$draftId",
      params: { draftId: id },
      // Switching tabs is not a page visit; Back leaves the drafts.
      replace: true,
    });
  const closeDraftTab = (id: string) => {
    closeTab(id);
    if (id !== selectedDraft?.draftId) return;
    const next = mostRecentDraft(
      openDrafts.filter((draft) => draft.draftId !== id),
    );
    if (next) void selectDraft(next.draftId);
    else void navigate({ to: "/drafts", replace: true });
  };
  // `/drafts` and a stale link resolve to a draft once; the URL then names it,
  // so another draft updating in the background never takes its place.
  const resolvedDraftId = selectedDraft?.draftId ?? null;
  useEffect(() => {
    if (leaving.current) return;
    if (resolvedDraftId && resolvedDraftId !== draftId)
      void navigate({
        to: "/drafts/$draftId",
        params: { draftId: resolvedDraftId },
        replace: true,
      });
  }, [draftId, navigate, resolvedDraftId]);
  useDraftTabs(
    selectedDraft ? openDrafts : NO_DRAFTS,
    selectedDraft?.draftId ?? null,
    selectDraft,
    closeDraftTab,
  );
  // The open drafts are the tabs, so the trail ends at the section.
  useAppBreadcrumbs(DRAFTS_TRAIL);

  const selectChange = (key: string) => {
    if (!selectedDraft) return;
    setSelection({ draftId: selectedDraft.draftId, key });
    // Choosing a change asks to inspect it, even if the pane was collapsed.
    setRightOpen(true);
  };

  /** Changes the draft as reviewed, and says so when the server refuses. */
  const changeDraft = async (
    change: (reviewed: {
      draftId: string;
      expectedLogSignature: string;
    }) => Promise<unknown>,
  ): Promise<boolean> => {
    if (!review) return false;
    setBusy("revise");
    setReviewError({ draftId: review.draftId, message: "" });
    try {
      await change({
        draftId: review.draftId,
        expectedLogSignature: review.logSignature,
      });
      return true;
    } catch (error) {
      setReviewError({
        draftId: review.draftId,
        message: lifecycleMessage(error),
      });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const runRevision = (op: RevisionOp) =>
    changeDraft((reviewed) => revise({ ...reviewed, ops: [op] }));
  const applyChoices = (choices: ConflictChoice[]) =>
    void changeDraft((reviewed) => resolveConflicts({ ...reviewed, choices }));

  /**
   * After a publish or discard: remember the draft as finished and find the
   * most recent draft still waiting, or null when none is left.
   */
  const finishDraft = async (id: string): Promise<string | null> => {
    const done = new Set(finished).add(id);
    setFinished(done);
    clearUnsent(id);
    let remaining = drafts;
    try {
      remaining = await getConvexClient().query(api.app.listDrafts, {});
    } catch {
      // The mutation has already succeeded, so a failed refresh must not fail
      // the action. Fall through on the drafts already in hand.
    }
    const next = mostRecentDraft(
      remaining.filter((draft) => !done.has(draft.draftId)),
    );
    return next?.draftId ?? null;
  };

  /** Shows what was published; without a dashboard, the next draft does. */
  const showPublished = async (id: string, dashboardId: string | null) => {
    if (dashboardId) leaving.current = true;
    const next = await finishDraft(id);
    if (!dashboardId) {
      toast.success("Draft published");
      if (next) void selectDraft(next);
      else void navigate({ to: "/", replace: true });
      return;
    }
    toast.success(
      "Draft published",
      next
        ? {
            action: {
              label: "Review next draft",
              onClick: () =>
                void navigate({
                  to: "/drafts/$draftId",
                  params: { draftId: next },
                }),
            },
          }
        : undefined,
    );
    void navigate({
      to: "/dashboards/$dashboardId",
      params: { dashboardId },
      replace: true,
    });
  };

  const handlePublish = () => {
    if (!review || review.publishBlocked || lifecycleInFlight.current) return;
    const sentBack = (selectedDraft?.openFeedbackCount ?? 0) > 0;
    if (sentBack || unsent.trim()) {
      const { draftId: id, logSignature } = review;
      setConfirmingPublish({ draftId: id, logSignature, sentBack });
    } else void publishReviewed();
  };

  const keepReviewing = () => {
    setConfirmingPublish(null);
    // The unsent comment is in the left pane, which may be collapsed.
    if (unsent.trim()) setLeftOpen(true);
  };

  const publishReviewed = async () => {
    if (!review || review.publishBlocked || lifecycleInFlight.current) return;
    lifecycleInFlight.current = true;
    const publishedId = review.draftId;
    const dashboardId = publishedDashboard(changes);
    setConfirmingPublish(null);
    setBusy("publish");
    setReviewError({ draftId: publishedId, message: "" });
    try {
      await publish({
        draftId: publishedId,
        expectedCommandCount: String(review.commandCount),
        expectedLogSignature: review.logSignature,
      });
      await showPublished(publishedId, dashboardId);
    } catch (error) {
      const message = lifecycleMessage(error);
      setReviewError({ draftId: publishedId, message });
      toast.error("Failed to publish draft", { description: message });
    } finally {
      lifecycleInFlight.current = false;
      setBusy(null);
    }
  };

  // Discard is offered once the review shows the steps it would erase (or if
  // the preview query failed, guarded by step count so the user is not trapped).
  const discardTarget = shownSteps(review, selectedDraft, isReviewError);
  const handleDiscard = () => {
    if (!discardTarget || lifecycleInFlight.current) return;
    setDiscarding(discardTarget);
  };

  const confirmDiscard = async () => {
    if (!discarding || lifecycleInFlight.current) return;
    lifecycleInFlight.current = true;
    const discardedId = discarding.draftId;
    setDiscarding(null);
    setBusy("discard");
    try {
      await discard(discardArgs(discarding));
      toast.success("Draft discarded");
      const next = await finishDraft(discardedId);
      if (next) void selectDraft(next);
      else void navigate({ to: "/drafts", replace: true });
    } catch (error) {
      toast.error("Failed to discard draft", {
        description: lifecycleMessage(error),
      });
    } finally {
      lifecycleInFlight.current = false;
      setBusy(null);
    }
  };

  const discardDialog = (
    <DiscardDraftDialog
      seen={discarding}
      live={liveDiscardTarget(discarding, drafts, review)}
      onCancel={() => setDiscarding(null)}
      onConfirm={() => void confirmDiscard()}
    />
  );

  const historySheet = (
    <PublishHistorySheet open={historyOpen} onOpenChange={setHistoryOpen} />
  );

  if (isLoadingDrafts || isDraftsError || !selectedDraft) {
    return (
      <AppLayout pageHeader={null} childrenClassName="overflow-hidden">
        <Workbench>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--surface-radius)] bg-neutral-bg-muted p-2 shadow-inner dark:bg-neutral-bg-dim">
            <NoOpenDraft
              status={draftsStatusOf(isLoadingDrafts, isDraftsError)}
              waiting={drafts.length}
              onReopenAll={reopenAll}
              onShowHistory={() => setHistoryOpen(true)}
            />
          </div>
        </Workbench>
        {discardDialog}
        {historySheet}
      </AppLayout>
    );
  }

  const centre = review ? (
    <DraftChangeList
      review={review}
      changes={changes}
      selectedKey={selectedChange?.key ?? null}
      onSelect={selectChange}
      names={names}
      reviewError={shownReviewError}
      onRetry={() => globalThis.location.reload()}
      busy={busy !== null}
      notice={
        review.conflicts.length > 0 && (
          <DraftConflicts
            key={review.draftId}
            review={review}
            names={names}
            busy={busy !== null}
            onResolve={applyChoices}
          />
        )
      }
      renderResult={(change) =>
        change.type === "node" && hasResult(change) ? (
          <ChangeResult
            change={change}
            diff={review.diff as PreviewDiff}
            artifacts={artifacts}
          />
        ) : null
      }
      onBindValue={(commandIndex, jsonPath, value) =>
        runRevision({ type: "bindOperand", commandIndex, jsonPath, value })
      }
    />
  ) : (
    <ReviewUnavailable pending={isLoadingReview || !isReviewError} />
  );

  const title = draftLabels(drafts).get(selectedDraft.draftId) ?? "";
  const summary = review ? draftChangeSummary(changes) : null;

  return (
    <AppLayout pageHeader={null} childrenClassName="overflow-hidden">
      <Workbench
        data-dashframe-draft-id={selectedDraft.draftId}
        leftOpen={leftOpen}
        left={<DraftConfigPane draft={selectedDraft} review={review} />}
        rightOpen={rightOpen && selectedChange !== null}
        right={
          selectedChange ? (
            <ChangeInspector
              // Remount per change so a pending remove confirm never carries over.
              key={selectedChange.key}
              change={selectedChange}
              busy={busy !== null}
              onRemoveStep={(commandIndex) =>
                runRevision({ type: "removeCommand", commandIndex })
              }
              names={names}
              openAction={
                selectedChange.type === "node" &&
                selectedChange.node.kind === "visualization" ? (
                  <OpenChartButton
                    visualizationId={selectedChange.node.nodeId}
                  />
                ) : undefined
              }
            />
          ) : null
        }
      >
        {/* Collapses by the header's own width so Publish and pane toggles
            never clip even when both workbench panes are open at 1024 px. */}
        <header className="@container flex h-10 min-w-0 shrink-0 items-center gap-1.5 overflow-hidden px-1 whitespace-nowrap [&>*]:shrink-0">
          <WorkbenchPaneToggle
            side="left"
            open={leftOpen}
            paneName="Draft"
            onToggle={toggleLeft}
          />
          <div className="flex min-w-0 flex-1 shrink items-center gap-1.5 overflow-hidden">
            {/* Where the draft sits is in the app bar's breadcrumb. */}
            <h1
              title={title}
              className="min-w-0 truncate px-1 text-[13px] font-semibold text-neutral-fg"
            >
              {title}
            </h1>
            {/* The draft at a glance, beside its first step's title. When the
                header narrows below 380 px (both panes open at 1024 px), the
                summary gives way before actions or the title disappear. */}
            {summary && (
              <span className="hidden shrink-0 text-xs text-neutral-fg-subtle tabular-nums @[380px]:inline">
                {summary.count}
              </span>
            )}
            {summary?.across && (
              <p className="hidden min-w-0 flex-1 truncate text-xs text-neutral-fg-subtle @[480px]:block">
                {`across ${summary.across}`}
              </p>
            )}
          </div>
          <Button
            size="sm"
            icon={CheckIcon}
            label="Publish"
            loading={busy === "publish"}
            disabled={!review || review.publishBlocked || busy !== null}
            onClick={handlePublish}
          />
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  label="More draft actions"
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon={MoreIcon}
                />
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => setHistoryOpen(true)}>
                <HistoryIcon className="mr-2 h-4 w-4" />
                Publish history
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={busy !== null || !discardTarget}
                onClick={handleDiscard}
                className="text-palette-danger focus:text-palette-danger"
              >
                <DeleteIcon className="mr-2 h-4 w-4" />
                Discard draft
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {selectedChange && (
            <WorkbenchPaneToggle
              side="right"
              open={rightOpen}
              paneName="Change"
              onToggle={toggleRight}
            />
          )}
        </header>

        <div
          id={DRAFT_PANEL_ID}
          role="tabpanel"
          aria-label={title}
          className="flex min-h-0 flex-1 flex-col overflow-hidden px-1 pb-1"
        >
          {centre}
        </div>
      </Workbench>
      {discardDialog}
      <PublishSentBackDialog
        draftId={confirmingPublish?.draftId ?? null}
        sentBack={publishSentBack(confirmingPublish, selectedDraft)}
        unsent={unsent}
        moved={publishMoved(confirmingPublish, review, selectedDraft)}
        onCancel={keepReviewing}
        onConfirm={() => void publishReviewed()}
      />
      {historySheet}
    </AppLayout>
  );
}

/**
 * The steps the review shows for the selected draft, when they are the
 * steps the draft holds now; falls back to count-only when the preview failed
 * so a broken or over-cap draft can still be discarded; null while loading.
 */
function shownSteps(
  review: DraftReview | undefined,
  draft: DraftSummary | null,
  reviewFailed: boolean,
): DiscardSnapshot | null {
  if (!draft) return null;
  if (review && review.commandCount === draft.commandCount) {
    const { draftId, commandCount, logSignature } = review;
    return { draftId, commandCount, logSignature };
  }
  if (reviewFailed) {
    return { draftId: draft.draftId, commandCount: draft.commandCount };
  }
  return null;
}

/**
 * The draft behind the open Discard dialog as it is now: its count from the
 * list, its signature from the review while that describes the same steps.
 * Null once the draft stops waiting.
 */
function liveDiscardTarget(
  discarding: DiscardSnapshot | null,
  drafts: DraftSummary[],
  review: DraftReview | undefined,
): { commandCount: number; logSignature?: string } | null {
  const draft = drafts.find((d) => d.draftId === discarding?.draftId);
  if (!draft) return null;
  const current =
    review?.draftId === draft.draftId &&
    review.commandCount === draft.commandCount;
  return {
    commandCount: draft.commandCount,
    ...(current ? { logSignature: review.logSignature } : {}),
  };
}

type DraftsStatus = "loading" | "error" | "ready";

function draftsStatusOf(isLoading: boolean, isError: boolean): DraftsStatus {
  if (isLoading) return "loading";
  return isError ? "error" : "ready";
}

/**
 * The centre when no draft is open: the list still loading or failed, every
 * tab closed, or nothing waiting for review — one heading, one line.
 */
function NoOpenDraft({
  status,
  waiting,
  onReopenAll,
  onShowHistory,
}: {
  status: DraftsStatus;
  waiting: number;
  onReopenAll: () => void;
  onShowHistory: () => void;
}) {
  if (status === "loading") return <CentreLoading label="Loading drafts…" />;
  if (status === "error")
    return (
      <CentreMessage
        role="alert"
        title="Couldn't load drafts"
        line="Something went wrong. Check your connection and try again."
        action={<ReloadButton />}
      />
    );
  if (waiting > 0)
    return (
      <CentreMessage
        title="No drafts open"
        line={`${waiting} draft${waiting === 1 ? " is" : "s are"} waiting for review.`}
        action={
          <Button variant="outline" label="Open drafts" onClick={onReopenAll} />
        }
      />
    );
  return (
    <CentreMessage
      title="No changes waiting for review"
      line="When an agent proposes changes to your project, they wait here until you publish them."
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <ConnectAgentButton />
          <Button
            variant="outline"
            label="Publish history"
            onClick={onShowHistory}
          />
        </div>
      }
    />
  );
}

function ReloadButton() {
  return (
    <Button
      variant="outline"
      label="Try again"
      onClick={() => globalThis.location.reload()}
    />
  );
}

/** The open draft's review is still loading, or failed to load. */
function ReviewUnavailable({ pending }: { pending: boolean }) {
  if (pending) return <CentreLoading label="Loading draft…" />;
  return (
    <CentreMessage
      role="alert"
      title="Couldn't load this draft"
      line="Something went wrong. Check your connection and try again."
      action={<ReloadButton />}
    />
  );
}

/**
 * Shows the open drafts as top-bar tabs while one is open. The strip is
 * rebuilt only when what it shows changes — the tab ids, labels, or the
 * active tab — so a page render does not re-register it; the handlers are
 * read at call time.
 */
function useDraftTabs(
  drafts: DraftSummary[],
  activeDraftId: string | null,
  onSelect: (draftId: string) => void,
  onClose: (draftId: string) => void,
) {
  const handlers = useRef({ onSelect, onClose });
  useLayoutEffect(() => {
    handlers.current = { onSelect, onClose };
  });
  const shown = activeDraftId ? JSON.stringify([...draftLabels(drafts)]) : null;
  const tabs = useMemo(() => {
    if (shown === null || activeDraftId === null) return null;
    const entries = JSON.parse(shown) as Array<[string, string]>;
    return {
      label: "Drafts",
      tabs: entries.map(([id, label]) => ({
        id,
        label,
        icon: <FileIcon className="size-3.5" />,
        closable: true,
      })),
      activeId: activeDraftId,
      onSelect: (id: string) => handlers.current.onSelect(id),
      onClose: (id: string) => handlers.current.onClose(id),
      panelId: DRAFT_PANEL_ID,
      findLabel: "Find a draft",
      findEmptyLabel: "No matching drafts.",
    };
  }, [shown, activeDraftId]);
  useTopBarTabs(tabs);
}
