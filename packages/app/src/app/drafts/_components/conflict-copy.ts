import {
  formatFilterValue,
  formatOperator,
  formatSortKeys,
} from "@/components/dashboards/override-field-row-utils";
import { KIND_LABELS } from "@/components/preview-diff/change-details";
import type { InsightFilter, InsightSort } from "@dashframe/types";
import { CHART_TYPE_METADATA } from "@dashframe/types";
import type { DraftReview } from "./draft-review";

export type DraftConflict = DraftReview["conflicts"][number];
export type ConflictPlace = DraftConflict["places"][number];

/** Names for the ids a conflicting value refers to. */
export interface ConflictNames {
  visualization: (id: string) => string | undefined;
  /** A field or metric, by its id. */
  column: (id: string) => string | undefined;
}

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
  names: ConflictNames,
): string {
  if (property === "tile" || property === "tilePlace") {
    const chart = names.visualization(String(item?.visualizationId));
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
  names: ConflictNames,
): string | null {
  if (property === "config") return null;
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
    case "filters":
      return listText(value, (filter: InsightFilter) => {
        const field = columnText(filter.field, names);
        return (
          field &&
          `${field} ${formatOperator(filter.operator)} ${formatFilterValue({
            ...filter,
            value: boundValue(filter.value),
          })}`
        );
      });
    case "sorts":
      return listText(value, (sort: InsightSort) => {
        const field = columnText(sort.field, names);
        return field && formatSortKeys([{ ...sort, field }]);
      });
    case "selectedFields":
      return listText(value, (id: string) => names.column(id));
    case "metrics":
      return listText(value, (metric: { name?: string }) => text(metric.name));
    default:
      return null;
  }
}

/** Every entry in words, or null if any one of them cannot be named. */
function listText<T>(
  value: unknown,
  describe: (entry: T) => string | null | undefined,
): string | null {
  if (!Array.isArray(value)) return null;
  const entries = value.map((entry) => describe(entry as T));
  return entries.every(Boolean) ? entries.join(", ") : null;
}

const UUID_IN_REFERENCE =
  /[0-9a-f]{8}[-_][0-9a-f]{4}[-_][0-9a-f]{4}[-_][0-9a-f]{4}[-_][0-9a-f]{12}/i;

/** A stored column reference is a column name, or an alias built on an id. */
function columnText(reference: string, names: ConflictNames): string | null {
  const id = UUID_IN_REFERENCE.exec(reference)?.[0].replaceAll("_", "-");
  return id ? (names.column(id) ?? null) : reference;
}

/** Commands may wrap a filter's value as `{ kind: "value", v }`. */
function boundValue(value: unknown): unknown {
  return value !== null && typeof value === "object" && "v" in value
    ? value.v
    : value;
}

function tileText(
  tile: Record<string, unknown>,
  names: ConflictNames,
): string | null {
  if (tile.type === "markdown") return text(tile.content) ?? "Empty note";
  const chart = names.visualization(String(tile.visualizationId));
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
