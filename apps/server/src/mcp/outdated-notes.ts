/**
 * Tells an agent which notes its draft leaves behind: a chart the note is about
 * now shows something else, and the draft does not rewrite the note.
 */
import type { PreviewDiff, PreviewOutdatedNote } from "@dashframe/types";
import type { ApplicationOperations } from "../host/application";

export async function draftOutdatedNotes(
  app: ApplicationOperations,
  scope: { principal: unknown; draftId: string },
): Promise<PreviewOutdatedNote[]> {
  try {
    const review = (await app.execute(
      "draftPublishReview",
      { draftId: scope.draftId },
      { principal: scope.principal },
    )) as { diff?: PreviewDiff } | null;
    return review?.diff?.outdatedNotes ?? [];
  } catch {
    // The batch is already saved, so no failure here may read as its failure.
    return [];
  }
}

export function outdatedNoteLines(
  notes: readonly PreviewOutdatedNote[],
): string[] {
  if (notes.length === 0) return [];
  return [
    ...notes.map(
      ({ noteId, dashboardId, dashboardName, content, chartNames }) => {
        const charts = chartNames
          .map((name) => JSON.stringify(name))
          .join(", ");
        return (
          `NOTE_MAY_BE_OUTDATED: note ${noteId} on dashboard "${dashboardName}" (${dashboardId}) ` +
          `was written before this draft changed ${charts}. It says: ${JSON.stringify(content)}`
        );
      },
    ),
    "Check each note against the changed charts and correct it with UpdateDashboardItem on the same draft. " +
      "If a note is not about those charts, set its aboutItemIds. If it still holds, leave it for the person to confirm.",
  ];
}
