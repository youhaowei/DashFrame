import type { LateBoundEntry } from "@/components/drafts/LateBoundFixControl";
import type { api } from "@dashframe/convex-backend/api";
import {
  KIND_LABELS,
  KIND_PLURALS,
} from "@/components/preview-diff/change-details";
import type {
  ArtifactKind,
  PreviewDiff,
  PreviewDirectNode,
  PreviewDownstreamNode,
} from "@dashframe/types";
import type { FunctionReturnType } from "convex/server";

export type DraftSummary = FunctionReturnType<
  typeof api.app.listDrafts
>[number];
export type DraftReview = FunctionReturnType<typeof api.app.draftPublishReview>;

/**
 * One change in the centre list. Most are the artifacts the draft touches,
 * with the draft's commands grouped under them. A command the preview could
 * not reach — the one that fails and any after it — has no artifact yet, so
 * it stands as its own step.
 */
export type DraftChange =
  | {
      type: "node";
      key: string;
      node: PreviewDirectNode;
      /** The draft's commands behind this artifact, in draft order. */
      commandIndexes: number[];
      lateBound: LateBoundEntry[];
      downstream: PreviewDownstreamNode[];
    }
  | {
      type: "step";
      key: string;
      commandIndex: number;
      path: string;
      /** The command the preview stopped at; later steps were not reached. */
      failing: boolean;
      lateBound: LateBoundEntry[];
    };

/**
 * What else the draft reaches, in things a reviewer knows. Cached results are
 * internal, so they are never listed or counted.
 */
export function affectedArtifacts(diff: PreviewDiff): PreviewDownstreamNode[] {
  return diff.affectedDownstream.filter(({ kind }) => kind !== "dataFrame");
}

export function draftChanges(review: DraftReview): DraftChange[] {
  const diff = review.diff as PreviewDiff;
  const lateBound = review.lateBound as LateBoundEntry[];
  const covered = new Set<number>();
  const changes: DraftChange[] = diff.directNodes.map((node) => {
    const commandIndexes = node.intent.map((intent) => intent.commandIndex);
    for (const index of commandIndexes) covered.add(index);
    return {
      type: "node",
      key: `node:${node.kind}:${node.nodeId}`,
      node,
      commandIndexes,
      lateBound: lateBound.filter((entry) =>
        commandIndexes.includes(entry.commandIndex),
      ),
      downstream: affectedArtifacts(diff).filter(
        (entry) => entry.via.kind === node.kind && entry.via.id === node.nodeId,
      ),
    };
  });
  review.commands.forEach((command, index) => {
    if (covered.has(index)) return;
    changes.push({
      type: "step",
      key: `step:${index}`,
      commandIndex: index,
      path: command.path,
      failing: diff.error?.commandIndex === index,
      lateBound: lateBound.filter((entry) => entry.commandIndex === index),
    });
  });
  return changes;
}

/**
 * The draft at a glance: how many changes, and across which artifacts —
 * "3 changes" and "1 insight, 2 charts and 1 report". Kinds keep the order
 * data flows in (source → table → insight → chart → report).
 */
export function draftChangeSummary(changes: DraftChange[]): {
  count: string;
  across: string | null;
} {
  const count = `${changes.length} change${changes.length === 1 ? "" : "s"}`;
  const byKind = new Map<ArtifactKind, number>();
  for (const change of changes)
    if (change.type === "node")
      byKind.set(change.node.kind, (byKind.get(change.node.kind) ?? 0) + 1);
  const parts = KIND_ORDER.filter((kind) => byKind.has(kind)).map((kind) => {
    const n = byKind.get(kind)!;
    return `${n} ${n === 1 ? KIND_LABELS[kind].toLowerCase() : KIND_PLURALS[kind]}`;
  });
  if (parts.length === 0) return { count, across: null };
  const across =
    parts.length === 1
      ? parts[0]!
      : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return { count, across };
}

const KIND_ORDER: readonly ArtifactKind[] = [
  "dataSource",
  "dataTable",
  "dataFrame",
  "insight",
  "visualization",
  "dashboard",
];

/** "setInsightFilter" → "Set insight filter", for a step with no summary. */
export function describePath(path: string): string {
  const words = path
    .replace(/Cmd$/, "")
    .replaceAll(/([A-Z])/g, " $1")
    .toLowerCase()
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export type DraftStatus =
  | { tone: "ready"; label: string }
  | { tone: "blocked"; label: string };

/**
 * Whether the draft can publish, and if not, the one reason that decides it.
 * A draft sent back can still publish, but it is not what the reviewer asked
 * for until its author answers.
 */
export function draftStatus(
  review: DraftReview,
  openFeedbackCount: number,
): DraftStatus {
  const unbound = review.lateBound.length;
  if (review.commandCount === 0)
    return { tone: "blocked", label: "No changes yet" };
  const conflicts = review.conflicts.length;
  if (conflicts > 0)
    return {
      tone: "blocked",
      label: `${conflicts} conflict${conflicts === 1 ? "" : "s"} to resolve`,
    };
  if ((review.diff as PreviewDiff).error)
    return { tone: "blocked", label: "A change can't be applied" };
  if (unbound > 0)
    return {
      tone: "blocked",
      label: `${unbound} value${unbound === 1 ? "" : "s"} to fill in`,
    };
  if (openFeedbackCount > 0)
    return { tone: "blocked", label: "Sent back for changes" };
  return { tone: "ready", label: "Ready to publish" };
}

/** A draft timestamp in milliseconds; 0 when it is missing or unreadable. */
export function epoch(value: string | null): number {
  if (!value) return 0;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

/** Drafts in the order they were made, so a tab keeps its place. */
export function sortDrafts(drafts: DraftSummary[]): DraftSummary[] {
  return drafts.toSorted((a, b) => epoch(a.createdAt) - epoch(b.createdAt));
}

/** The draft touched last; what `/drafts` opens. */
export function mostRecentDraft(
  drafts: DraftSummary[],
): DraftSummary | undefined {
  return drafts.reduce<DraftSummary | undefined>(
    (latest, draft) =>
      !latest ||
      epoch(draft.updatedAt ?? draft.createdAt) >
        epoch(latest.updatedAt ?? latest.createdAt)
        ? draft
        : latest,
    undefined,
  );
}

const TIME = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const DATE_TIME = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function baseLabel(draft: DraftSummary): string {
  return draft.title ?? "Empty draft";
}

/**
 * Each draft's tab label, keyed by id. A label two drafts share gets the time
 * each was created ("… · 4:27 PM"), the date too when the times collide, and
 * a short piece of the id when even those match.
 */
export function draftLabels(drafts: DraftSummary[]): Map<string, string> {
  const withSuffix = (
    labels: Map<string, string>,
    format: Intl.DateTimeFormat,
  ): Map<string, string> => {
    const counts = new Map<string, number>();
    for (const label of labels.values())
      counts.set(label, (counts.get(label) ?? 0) + 1);
    return new Map(
      drafts.map((draft) => {
        const label = labels.get(draft.draftId)!;
        const created = epoch(draft.createdAt);
        return [
          draft.draftId,
          (counts.get(label) ?? 0) > 1 && created > 0
            ? `${baseLabel(draft)} · ${format.format(created)}`
            : label,
        ];
      }),
    );
  };
  const base = new Map(
    drafts.map((draft) => [draft.draftId, baseLabel(draft)]),
  );
  const dated = withSuffix(withSuffix(base, TIME), DATE_TIME);
  // Drafts made in the same minute still match; a short piece of each id
  // tells them apart and stays the same across renders.
  const counts = new Map<string, number>();
  for (const label of dated.values())
    counts.set(label, (counts.get(label) ?? 0) + 1);
  return new Map(
    [...dated].map(([id, label]) => [
      id,
      (counts.get(label) ?? 0) > 1 ? `${label} · ${id.slice(0, 6)}` : label,
    ]),
  );
}

/**
 * The dashboard to open once these changes are published: one the draft makes,
 * else one it edits, else the only one its charts are on. Null when the draft
 * reaches none, or several without naming any.
 */
export function publishedDashboard(changes: DraftChange[]): string | null {
  const nodes = changes.flatMap((change) =>
    change.type === "node" && change.node.change !== "noop" ? [change] : [],
  );
  const dashboards = nodes
    .map(({ node }) => node)
    .filter(
      ({ kind, proposedDefinition }) =>
        kind === "dashboard" && proposedDefinition.deleted !== true,
    );
  const direct =
    dashboards.find(({ change }) => change === "create") ?? dashboards[0];
  if (direct) return direct.nodeId;
  const reached = new Set(
    nodes
      .flatMap(({ downstream }) => downstream)
      .filter(({ kind }) => kind === "dashboard")
      .map(({ nodeId }) => nodeId),
  );
  return reached.size === 1 ? ([...reached][0] ?? null) : null;
}
