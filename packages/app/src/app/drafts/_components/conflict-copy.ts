import { KIND_LABELS } from "@/components/preview-diff/change-details";
import {
  readableValue,
  type ChangeNames,
} from "@/components/preview-diff/readable-values";
import { CHART_TYPE_METADATA } from "@dashframe/types";
import type { DraftReview } from "./draft-review";

export type DraftConflict = DraftReview["conflicts"][number];
export type ConflictPlace = DraftConflict["places"][number];

/** Definitions with no short form worth reading; only that they changed. */
const OPAQUE = new Set([
  "config",
  "options",
  "sourceSchema",
  "origin",
  "dataFrameId",
  "lastFetchedAt",
]);

const PROPERTY_LABELS: Record<string, string> = {
  name: "Name",
  description: "Description",
  controls: "Controls",
  chartType: "Chart type",
  encoding: "Chart columns",
  options: "Chart settings",
  insightId: "Insight",
  source: "Source",
  selectedFields: "Fields",
  metrics: "Metrics",
  filters: "Filters",
  sorts: "Sorting",
  joins: "Joins",
  reporting: "Grouping and totals",
  runtimeControls: "Viewer controls",
  config: "Connection settings",
  sourceSchema: "Source columns",
  origin: "Origin",
  dataFrameId: "Loaded data",
  lastFetchedAt: "Loaded data",
};

const quote = (text: string) => `“${text}”`;
const named = (noun: string, name?: string) =>
  name ? `${noun} ${quote(name)}` : noun;
const REMOVABLE = new Set(["tile", "tilePlace", "field", "metric"]);

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** What conflicts, without the artifact it is on: "Filters", "Chart “Revenue”". */
export function placeLabel(
  { property, item, kind }: ConflictPlace,
  names: ChangeNames,
): string {
  if (property === "tile" || property === "tilePlace") {
    const chart = names.visualization?.(String(item?.visualizationId));
    const label = item?.type === "markdown" ? "Note" : named("Chart", chart);
    return property === "tilePlace" ? `${label}, position and size` : label;
  }
  if (property === "field" || property === "metric") {
    return named(property === "field" ? "Field" : "Metric", text(item?.name));
  }
  if (property === "artifact") return `The whole ${kindNoun(kind)}`;
  return PROPERTY_LABELS[property] ?? "Settings";
}

export function kindNoun(kind: ConflictPlace["kind"]): string {
  return KIND_LABELS[kind].toLowerCase();
}

/**
 * One side's value in words, or null when it has no short, readable form; the
 * caller then says that it changed instead of printing its definition.
 */
export function describeSide(
  { property }: ConflictPlace,
  value: unknown,
  names: ChangeNames,
): string | null {
  if (OPAQUE.has(property)) return null;
  if (value === undefined) return REMOVABLE.has(property) ? "Removed" : "None";
  switch (property) {
    case "name":
    case "description":
      return typeof value === "string" ? quote(value) : null;
    case "chartType":
      return (
        CHART_TYPE_METADATA[value as keyof typeof CHART_TYPE_METADATA]
          ?.displayName ?? null
      );
    case "tile":
      return tileText(value as Record<string, unknown>, names);
    case "tilePlace": {
      const { x, y, width, height } = value as Record<string, number>;
      return `Column ${x! + 1}, row ${y! + 1}, ${width} × ${height}`;
    }
    default:
      return readableValue(property, value, names);
  }
}

function tileText(
  tile: Record<string, unknown>,
  names: ChangeNames,
): string | null {
  if (tile.type === "markdown") return text(tile.content) ?? "Empty note";
  const chart = names.visualization?.(String(tile.visualizationId));
  if (!chart) return null;
  return tile.view === "table" ? `${quote(chart)} as a table` : quote(chart);
}

/** The draft steps a conflict drops, in the words the change list uses. */
export function stepSummaries(
  review: DraftReview,
  indexes: readonly number[],
  describePath: (path: string) => string,
): string[] {
  const summaries = new Map(
    review.diff.directNodes.flatMap((node) =>
      node.intent.map((step) => [step.commandIndex, step.summary] as const),
    ),
  );
  return indexes.map(
    (index) =>
      summaries.get(index) ?? describePath(review.commands[index]?.path ?? ""),
  );
}
