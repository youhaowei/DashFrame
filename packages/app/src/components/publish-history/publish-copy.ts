import { KIND_LABELS } from "@/components/preview-diff/change-details";
import type { api } from "@dashframe/convex-backend/api";
import type { FunctionReturnType } from "convex/server";

export type Publication = FunctionReturnType<
  typeof api.publications.listPublications
>["page"][number];
export type UndoReview = FunctionReturnType<typeof api.publications.reviewUndo>;

const kindLabel = (kind: keyof typeof KIND_LABELS) =>
  KIND_LABELS[kind].toLowerCase();
const named = ({
  kind,
  name,
}: {
  kind: keyof typeof KIND_LABELS;
  name: string;
}) => `${kindLabel(kind)} “${name}”`;

/** The entry's heading: why it was made, or failing that what it did first. */
export function publicationTitle(entry: Publication): string {
  const title = entry.intent ?? entry.title;
  if (entry.action === "undo") return `Undid “${title}”`;
  if (entry.action === "restore") return `Put back “${title}”`;
  return title;
}

/** Who made the change. The person who published it is always the owner. */
export function publicationAuthor({ author }: Publication): string {
  if (author.kind === "user") return "You";
  return author.name ?? "An agent that gave no name";
}

const CHANGE_VERBS = { create: "Added", update: "Changed", delete: "Deleted" };

/** One line per artifact, with the steps behind an edit under it. */
export function publicationChanges(entry: Publication) {
  return entry.artifacts.map((artifact) => ({
    key: `${artifact.kind}:${artifact.id}`,
    text: `${CHANGE_VERBS[artifact.change]} ${named(artifact)}`,
    steps:
      artifact.change === "update"
        ? [
            ...new Set(
              entry.steps
                .filter((step) => step.artifactId === artifact.id)
                .map((step) => step.summary),
            ),
          ]
        : [],
  }));
}

const BLOCKED_COPY: Record<NonNullable<UndoReview["blocked"]>, string> = {
  nothing:
    "There is nothing left to undo. What this publish changed has since been deleted or changed back.",
  dataDeleted:
    "This publish deleted a table or data source. Its data is gone, so it can't be put back. Add the source again to restore it.",
  sourceDeleted:
    "What this publish changed used to read from something that has since been deleted, so the earlier version would not work.",
  unfinishedCharts:
    "A dashboard this publish added has unfinished charts on it. Finish or discard them, then undo.",
  dependedOn:
    "Later changes build on this publish, so the earlier version would not work. Undo the later changes first.",
};

function list(parts: string[]): string {
  if (parts.length < 2) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** What the person should know before undoing, worst first. Empty when clean. */
export function undoImpact(review: UndoReview): string[] {
  if (review.blocked) return [BLOCKED_COPY[review.blocked]];
  const lines: string[] = [];
  const say = (text: string) =>
    lines.push(text[0]!.toUpperCase() + text.slice(1));
  for (const item of [...review.effects, ...review.alsoAffected])
    if (item.losesData)
      say(
        `${named(item)} will be deleted along with its data. This can't be put back.`,
      );
  for (const item of review.effects) {
    if (item.overwrites.length)
      say(
        `${named(item)} was edited after this publish. Those edits to its ${list(item.overwrites)} will be lost.`,
      );
    else if (item.effect === "remove" && item.editedSince)
      say(
        `${named(item)} was edited after this publish. It will be deleted with those edits.`,
      );
    else if (item.editedSince)
      say(`${named(item)} was edited after this publish. Those edits stay.`);
  }
  for (const item of review.alsoAffected) {
    if (item.effect === "breaks")
      say(
        `${named(item)} uses something this publish added, and will stop working.`,
      );
    else if (item.effect === "losesTiles")
      say(`${named(item)} will lose the charts that are deleted.`);
    else if (!item.losesData)
      say(`${named(item)} was made from this publish and will be deleted too.`);
  }
  return lines;
}

export function undoErrorCopy(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message.includes("changed since review"))
    return "Something changed just now. Check the impact below, then undo again.";
  if (message.includes("already undone"))
    return "This publish has already been undone.";
  return "Something went wrong. Check your connection and try again.";
}
