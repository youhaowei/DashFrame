import type { PreviewDirectNode } from "@dashframe/types";
import { dashboardItems } from "./dashboard-layout";

export interface NoteChange {
  id: string;
  change: "added" | "changed" | "removed";
  before?: string;
  after?: string;
}

function notes(items: unknown): Map<string, string> {
  return new Map(
    dashboardItems(items)
      .filter((item) => item.type === "markdown")
      .map((item) => [item.id, item.content ?? ""]),
  );
}

/** The notes whose text a dashboard change adds, edits or removes, whole. */
export function noteChanges(node: PreviewDirectNode): NoteChange[] {
  const { items } = node.proposedDefinition;
  // An update carries only what it changes; without tiles, no note moved.
  if (!Array.isArray(items)) return [];
  const before = notes(node.before?.items ?? node.before?.layout);
  const after = notes(items);
  const changes: NoteChange[] = [];
  for (const [id, text] of after) {
    const prior = before.get(id);
    if (prior === undefined) changes.push({ id, change: "added", after: text });
    else if (prior !== text)
      changes.push({ id, change: "changed", before: prior, after: text });
  }
  for (const [id, text] of before)
    if (!after.has(id)) changes.push({ id, change: "removed", before: text });
  return changes;
}
