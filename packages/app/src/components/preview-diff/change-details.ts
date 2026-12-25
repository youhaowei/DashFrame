/**
 * Labels and change-detail derivation for a PreviewDiff, shared by the drafts
 * review surface. `getChangeDetails` turns a direct node's before slice and
 * proposed definition into the per-key rows a reviewer reads.
 */

import { sanitizeDashboardItemUpdates } from "@dashframe/server/dashboard-item-updates";
import { CHART_TYPE_METADATA } from "@dashframe/types";
import type {
  ArtifactKind,
  PreviewDirectNode,
  PreviewDownstreamNode,
} from "@dashframe/types";
import {
  isRecord,
  readableFilters,
  readableValue,
  sentenceCase,
  type ChangeNames,
} from "./readable-values";

export type { ChangeNames } from "./readable-values";

/** Each artifact kind in the words the rest of the app uses (GLOSSARY.md). */
export const KIND_LABELS: Record<ArtifactKind, string> = {
  dataSource: "Data source",
  dataTable: "Table",
  insight: "Insight",
  // Frames are internal cached results, not artifacts users browse.
  dataFrame: "Cached result",
  visualization: "Chart",
  dashboard: "Dashboard",
};

/** Plural nouns for counts such as "3 dashboards". */
export const KIND_PLURALS: Record<ArtifactKind, string> = {
  dataSource: "data sources",
  dataTable: "tables",
  insight: "insights",
  dataFrame: "cached results",
  visualization: "charts",
  dashboard: "dashboards",
};

export const CHANGE_LABELS: Record<PreviewDirectNode["change"], string> = {
  create: "New",
  update: "Changed",
  noop: "Unchanged",
};

export const CHANGE_COLORS: Record<
  PreviewDirectNode["change"],
  "success" | "primary" | "secondary"
> = {
  create: "success",
  update: "primary",
  noop: "secondary",
};

export const FLAG_COLORS: Record<
  PreviewDownstreamNode["flag"],
  "warning" | "secondary" | "danger"
> = {
  recompute: "secondary",
  stale: "secondary",
  orphaned: "danger",
  losesTiles: "warning",
};

export const FLAG_LABELS: Record<PreviewDownstreamNode["flag"], string> = {
  recompute: "Will update",
  stale: "Will update",
  orphaned: "Loses its source",
  losesTiles: "Loses tiles",
};

export type ChangeDetail = {
  /** What changed, as the definition names it ("chartType", "item added"). */
  key: string;
  /** `key` in the reviewer's words, sentence case ("Chart type", "Tile added"). */
  label: string;
  before: unknown;
  after: unknown;
  /**
   * The change as a reviewer reads it: "Product → Channel", or one phrase for
   * an item added to or removed from a list, where one side is empty.
   */
  note: string;
  /** Technical detail worth keeping but not leading with, e.g. a tile's place. */
  meta?: string;
  /** The change decides which data is counted, so it must always be shown. */
  leavesRowsOut?: boolean;
};

type DetailRow = Omit<ChangeDetail, "label" | "note"> & { note?: string };

const KEY_LABELS: Record<string, string> = {
  chartType: "Chart type",
  spec: "Chart settings",
  selectedFields: "Selected fields",
  baseTableId: "Base table",
  visualizationId: "Chart",
  insightId: "Insight",
  dataSourceId: "Data source",
  runtimeControls: "Viewer controls",
  items: "Tiles",
  aboutItemIds: "Charts the note is about",
  sorts: "Sort",
};

/** Settings kept in one object that a reviewer reads one at a time. */
const SETTING_LABELS: Record<string, Record<string, string>> = {
  encoding: {
    x: "X axis",
    y: "Y axis",
    xType: "X axis type",
    yType: "Y axis type",
    xTransform: "X axis date grouping",
    yTransform: "Y axis date grouping",
    seriesOrder: "Category order",
    seriesColors: "Category colors",
    valueLabels: "Value labels",
    legend: "Legend",
    areaFill: "Area fill",
  },
  reporting: {
    dateRange: "Period",
    dateGrains: "Date grouping",
    pivotFields: "Pivot columns",
    measureIds: "Shown metrics",
    topN: "Top groups",
    limit: "Group limit",
  },
};

/** "selectedFields" → "Selected fields"; a known key gets its product word. */
function humanizeKey(key: string): string {
  const known = KEY_LABELS[key];
  if (known) return known;
  if (!/^[a-z][A-Za-z0-9]*$/.test(key)) return key;
  return sentenceCase(key);
}

/** A detail key as a sentence-case label: "item added" → "Tile added". */
export function changeLabel(key: string): string {
  return key
    .split(" · ")
    .map((part, index) => {
      if (index > 0 || /^[a-z][A-Za-z0-9]*$/.test(part))
        return humanizeKey(part);
      const text = part.replace(/^item\b/, "tile");
      return text.charAt(0).toUpperCase() + text.slice(1);
    })
    .join(" · ");
}

function chartTypeName(value: unknown): string {
  if (typeof value !== "string") return readableValue("chartType", value);
  return (
    CHART_TYPE_METADATA[value as keyof typeof CHART_TYPE_METADATA]
      ?.displayName ?? value
  );
}

/** An encoding or grouping change as one row per setting that differs. */
function settingRows(row: DetailRow): ChangeDetailInput[] {
  const labels = SETTING_LABELS[row.key];
  if (!labels || row.note !== undefined) return [row];
  const before = isRecord(row.before) ? row.before : {};
  const after = isRecord(row.after) ? row.after : {};
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => !valuesMatch(before[key], after[key]))
    .map((key) => ({
      key: `${row.key} · ${key}`,
      label: labels[key] ?? sentenceCase(key),
      before: before[key],
      after: after[key],
    }));
}

type ChangeDetailInput = DetailRow & { label?: string };

/** Rows a reviewer can read: labels, and names in place of ids and enums. */
function presentDetails(
  rows: DetailRow[],
  names?: ChangeNames,
): ChangeDetail[] {
  return rows.flatMap(settingRows).map((row) => ({
    ...row,
    label: row.label ?? changeLabel(row.key),
    note: row.note ?? changeNote(row, names),
  }));
}

/** The setting a row is about: "reporting · limit" → "limit". */
function settingKey(key: string): string {
  return key.split(" · ").at(-1) ?? key;
}

function changeNote(row: DetailRow, names?: ChangeNames): string {
  if (row.key === "chartType")
    return row.before === undefined || row.before === null
      ? `Set to ${chartTypeName(row.after)}`
      : `${chartTypeName(row.before)} → ${chartTypeName(row.after)}`;
  const valueKey = settingKey(row.key);
  // A note's text is shown whole, before and after, under the change.
  if (valueKey === "content") return "Text changed";
  // Tile ids mean nothing to a reviewer, and their charts' names are not here.
  if (valueKey === "aboutItemIds") {
    if (!Array.isArray(row.after)) return "Every chart";
    return `${row.after.length} chosen`;
  }
  const read = (value: unknown) =>
    readableValue(valueKey, redactSecretRefs(value), names);
  return `${read(row.before)} → ${read(row.after)}`;
}

type NestedCollectionKey = "fields" | "metrics" | "joins";

function comparableBefore(
  before: Record<string, unknown>,
): Record<string, unknown> {
  const definition = isRecord(before.definition) ? before.definition : {};
  // The row-level slice wins so persisted columns override same-named definition keys.
  return { ...definition, ...before };
}

function valuesMatch(before: unknown, after: unknown): boolean {
  if (Object.is(before, after)) return true;
  if (Array.isArray(before) && Array.isArray(after)) {
    return (
      before.length === after.length &&
      before.every((value, index) => valuesMatch(value, after[index]))
    );
  }
  if (!isRecord(before) || !isRecord(after)) return false;

  const beforeKeys = Object.keys(before);
  const afterKeys = Object.keys(after);
  return (
    beforeKeys.length === afterKeys.length &&
    beforeKeys.every(
      (key) =>
        Object.hasOwn(after, key) && valuesMatch(before[key], after[key]),
    )
  );
}

function redactSecretRefs(value: unknown): unknown {
  if (
    typeof value === "string" &&
    /^secret:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
  ) {
    return "••••••";
  }
  if (Array.isArray(value)) return value.map(redactSecretRefs);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, redactSecretRefs(entry)]),
  );
}

function dashboardItemUpdateDetails(
  before: Record<string, unknown>,
  proposed: Record<string, unknown>,
): DetailRow[] | null {
  if (typeof proposed.itemId !== "string" || !isRecord(proposed.updates)) {
    return null;
  }
  const layout = comparableBefore(before).layout;
  if (!Array.isArray(layout)) return null;
  const item = layout.find(
    (candidate) => isRecord(candidate) && candidate.id === proposed.itemId,
  );
  if (!isRecord(item)) return null;

  return Object.entries(sanitizeDashboardItemUpdates(proposed.updates))
    .filter(([key, after]) => !valuesMatch(item[key], after))
    .map(([key, after]) => ({ key, before: item[key], after }));
}

function nestedUpdateDetails(
  before: Record<string, unknown>,
  proposed: Record<string, unknown>,
  collectionKey: NestedCollectionKey,
  targetId: unknown,
): DetailRow[] | null {
  if (!isRecord(proposed.updates)) return null;
  const target = findNestedTarget(before, collectionKey, targetId);
  if (!target) return null;

  return Object.entries(proposed.updates)
    .filter(([key, after]) => !valuesMatch(target[key], after))
    .map(([key, after]) => ({ key, before: target[key], after }));
}

function findNestedTarget(
  before: Record<string, unknown>,
  collectionKey: NestedCollectionKey,
  targetId: unknown,
): Record<string, unknown> | null {
  const collection = comparableBefore(before)[collectionKey];
  if (!Array.isArray(collection)) return null;

  let target: unknown;
  if (collectionKey === "joins") {
    target = collection[typeof targetId === "number" ? targetId : -1];
  } else {
    target = collection.find((item) => isRecord(item) && item.id === targetId);
  }
  return isRecord(target) ? target : null;
}

function nestedTargetLabel(
  before: Record<string, unknown>,
  collectionKey: NestedCollectionKey,
  targetId: unknown,
): string {
  const kind = collectionKey === "joins" ? "join" : collectionKey.slice(0, -1);
  const target = findNestedTarget(before, collectionKey, targetId);
  if (!target || typeof target.name !== "string") {
    const targetLabel =
      typeof targetId === "string" &&
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(targetId)
        ? `${targetId.slice(0, 8)}…`
        : targetId;
    return collectionKey === "joins"
      ? `join #${targetId}`
      : `${kind} ${targetLabel}`;
  }

  return `${kind} ${target.name}`;
}

function fallbackUpdateDetails(
  proposed: Record<string, unknown>,
): DetailRow[] | null {
  if (!isRecord(proposed.updates)) return null;
  return Object.entries(proposed.updates).map(([key, after]) => ({
    key,
    before: undefined,
    after,
  }));
}

type IdentifiedItem = Record<string, unknown> & { id: string };

/** The list's items when each has an id no other item shares, else null. */
function identifiedItems(value: unknown): IdentifiedItem[] | null {
  if (!Array.isArray(value)) return null;
  const items = value.filter(
    (item): item is IdentifiedItem =>
      isRecord(item) && typeof item.id === "string",
  );
  const unique = new Set(items.map((item) => item.id)).size === items.length;
  return unique && items.length === value.length ? items : null;
}

function shortId(id: unknown): string {
  return typeof id === "string" && id.length > 8
    ? `${id.slice(0, 8)}…`
    : String(id);
}

const TEXT_PREVIEW_LENGTH = 40;

/** The start of a text block's content on one line, e.g. "Weekly summary…". */
function textPreview(content: unknown): string | null {
  if (typeof content !== "string") return null;
  // Strip leading Markdown block markers (headings, quotes, list bullets) only
  // when followed by whitespace, so negative numbers like "-5% revenue" stay intact.
  let line = content.replace(/\s+/g, " ").trim();
  while (/^(?:#{1,6}|>|[-*+]) /.test(line)) {
    line = line.replace(/^(?:#{1,6}|>|[-*+]) /, "");
  }
  if (!line) return null;
  return line.length > TEXT_PREVIEW_LENGTH
    ? `${line.slice(0, TEXT_PREVIEW_LENGTH).trimEnd()}…`
    : line;
}

const BINARY_OPERATOR_SYMBOLS: Record<string, string> = {
  add: "+",
  subtract: "−",
  multiply: "×",
  divide: "/",
};

function formatMeasureExpression(
  value: unknown,
  names?: ChangeNames,
  depth = 0,
): string | null {
  if (depth > 8 || value === null || value === undefined) return null;
  if (typeof value === "string") return value.trim() || null;
  if (!isRecord(value) || typeof value.kind !== "string") return null;
  if (value.kind === "constant" && typeof value.value === "number")
    return String(value.value);
  if (value.kind === "measure" && typeof value.measureId === "string")
    return names?.metric?.(value.measureId) ?? shortId(value.measureId);
  if (value.kind === "binary" && typeof value.operator === "string") {
    const left = formatMeasureExpression(value.left, names, depth + 1);
    const right = formatMeasureExpression(value.right, names, depth + 1);
    const symbol = BINARY_OPERATOR_SYMBOLS[value.operator] ?? value.operator;
    if (left && right) {
      const formatted = `${left} ${symbol} ${right}`;
      return depth > 0 ? `(${formatted})` : formatted;
    }
  }
  return null;
}

/**
 * One list item as a reviewer recognises it: its name, else what it is. A
 * report tile reads as its chart's name, or a note's opening words.
 */
function itemLabel(
  item: IdentifiedItem,
  names?: ChangeNames,
  options?: { fallbackId?: boolean },
): string {
  if (typeof item.name === "string" && item.name) return `“${item.name}”`;
  if (item.type === "visualization") {
    const id =
      typeof item.visualizationId === "string"
        ? item.visualizationId
        : undefined;
    const name = id ? names?.visualization?.(id) : undefined;
    if (name) return `chart “${name}”`;
    return options?.fallbackId && id ? `chart ${shortId(id)}` : "a chart";
  }
  if (item.type === "markdown") {
    const preview = textPreview(item.content);
    return preview ? `note “${preview}”` : "a note";
  }
  return shortId(item.id);
}

/** Where a report tile sits, for the secondary line: "Position (0, 0) · 6×6". */
function itemPlacement(item: IdentifiedItem): string | undefined {
  const { x, y, width, height } = item;
  if (![x, y, width, height].every((n) => typeof n === "number"))
    return undefined;
  return `Position (${String(x)}, ${String(y)}) · ${String(width)}×${String(height)}`;
}

/** A tile whose chart name is unknown keeps its id, quietly, for tracing. */
function itemMeta(
  item: IdentifiedItem,
  names?: ChangeNames,
): string | undefined {
  const parts: string[] = [];
  const placement = itemPlacement(item);
  if (placement) parts.push(placement);
  if (
    item.type === "visualization" &&
    typeof item.visualizationId === "string" &&
    !names?.visualization?.(item.visualizationId)
  )
    parts.push(`Chart ${shortId(item.visualizationId)}`);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** The label plus what the item is, e.g. a metric's aggregation. */
function itemSummary(item: IdentifiedItem, names?: ChangeNames): string {
  const parts = [itemLabel(item, names)];
  const expression = formatMeasureExpression(item.expression, names);
  if (expression) parts.push(`formula: ${expression}`);
  else if (typeof item.aggregation === "string")
    parts.push(
      typeof item.columnName === "string"
        ? `${item.aggregation} of ${item.columnName}`
        : item.aggregation,
    );
  // Rows a metric leaves out change its number as much as an insight's filter.
  const counted = readableFilters(item.filters, names);
  if (counted) parts.push(`only where ${counted}`);
  return parts.join(", ");
}

const SUMMARIZED_LIST_KEYS = new Set(["items", "metrics", "fields"]);

/**
 * A list of identified items (report items, metrics, fields) as added,
 * removed, and per-field changed rows, instead of two near-identical JSON
 * blobs; a move of the items both lists keep is one more row. Null when the
 * list is not one of the supported collections, is not keyed by unique ids,
 * or only its order changed, so the caller shows the whole value (preserving
 * full predicates for collections like filters).
 */
function listItemDetails(
  key: string,
  before: unknown,
  after: unknown,
  names?: ChangeNames,
): DetailRow[] | null {
  const beforeItems = identifiedItems(before ?? []);
  const afterItems = identifiedItems(after);
  if (!beforeItems || !afterItems) return null;
  const noun = key.endsWith("s") ? key.slice(0, -1) : key;
  const beforeById = new Map(beforeItems.map((item) => [item.id, item]));
  const afterIds = new Set(afterItems.map((item) => item.id));
  const details: DetailRow[] = [];
  for (const item of afterItems) {
    const previous = beforeById.get(item.id);
    if (!previous) {
      details.push({
        key: `${noun} added`,
        before: undefined,
        after: item,
        note: `Added ${itemSummary(item, names)}`,
        meta: itemMeta(item, names),
      });
      continue;
    }
    details.push(...keptItemDetails(key, previous, item, names));
  }
  for (const item of beforeItems)
    if (!afterIds.has(item.id))
      details.push({
        key: `${noun} removed`,
        before: item,
        after: undefined,
        note: `Removed ${itemSummary(item, names)}`,
        meta: itemMeta(item, names),
      });
  if (details.length === 0) return null;
  const moved = orderDetail(noun, beforeItems, afterItems, names);
  return moved ? [...details, moved] : details;
}

function placeOf({ x, y, width, height }: Record<string, unknown>) {
  return { x, y, width, height };
}

/** A tile's new place as one phrase; its grid numbers stay secondary. */
function placementDetail(
  label: string,
  previous: IdentifiedItem,
  item: IdentifiedItem,
): DetailRow | null {
  const before = placeOf(previous);
  const after = placeOf(item);
  if (valuesMatch(before, after)) return null;
  const moved = before.x !== after.x || before.y !== after.y;
  const resized =
    before.width !== after.width || before.height !== after.height;
  let note = moved ? "Moved" : "Resized";
  if (moved && resized) note = "Moved and resized";
  return {
    key: `${label} · place`,
    before,
    after,
    note,
    meta: itemPlacement(item),
  };
}

/** What differs in an item both lists hold. */
function keptItemDetails(
  key: string,
  previous: IdentifiedItem,
  item: IdentifiedItem,
  names?: ChangeNames,
): DetailRow[] {
  const label = itemLabel(previous, names, { fallbackId: true });
  if (key !== "items")
    return changedFieldRows(
      `${key.replace(/s$/, "")} ${label}`,
      previous,
      item,
    );
  // A tile already reads as what it holds ("chart “Revenue”"). Its short chart
  // id fallback keeps rows distinguishable while names are loading.
  const placed = placementDetail(label, previous, item);
  return [
    ...(placed ? [placed] : []),
    ...changedFieldRows(label, previous, { ...item, ...placeOf(previous) }),
  ];
}

/** One row per field that differs between two versions of an item. */
function changedFieldRows(
  label: string,
  previous: Record<string, unknown>,
  item: Record<string, unknown>,
): DetailRow[] {
  const rows: DetailRow[] = [];
  for (const field of new Set([...Object.keys(previous), ...Object.keys(item)]))
    if (!valuesMatch(previous[field], item[field]))
      rows.push({
        key: `${label} · ${field}`,
        before: previous[field],
        after: item[field],
      });
  return rows;
}

/** A row for the items both lists keep, when their order changed. */
function orderDetail(
  noun: string,
  beforeItems: IdentifiedItem[],
  afterItems: IdentifiedItem[],
  names?: ChangeNames,
): DetailRow | null {
  const kept = (items: IdentifiedItem[], others: IdentifiedItem[]) => {
    const ids = new Set(others.map((item) => item.id));
    return items.filter((item) => ids.has(item.id));
  };
  const keptBefore = kept(beforeItems, afterItems);
  const keptAfter = kept(afterItems, beforeItems);
  if (keptBefore.every((item, index) => item.id === keptAfter[index]?.id))
    return null;
  const order = (items: IdentifiedItem[]) =>
    items
      .map((item) => itemLabel(item, names, { fallbackId: true }))
      .join(", ");
  return {
    key: `${noun} order`,
    before: keptBefore.map((item) => item.id),
    after: keptAfter.map((item) => item.id),
    note: `Order changed: ${order(keptBefore)} → ${order(keptAfter)}`,
  };
}

export function getChangeDetails(
  node: PreviewDirectNode,
  names?: ChangeNames,
): ChangeDetail[] {
  const rows =
    node.kind === "insight" && node.change === "create"
      ? newInsightDetails(node.proposedDefinition, names)
      : presentDetails(changeRows(node, names), names);
  if (node.kind !== "insight") return rows;
  const marked = rows.map((row) =>
    leavesRowsOut(row) ? { ...row, leavesRowsOut: true } : row,
  );
  return marked.toSorted(
    (a, b) =>
      Number(b.leavesRowsOut ?? false) - Number(a.leavesRowsOut ?? false),
  );
}

const LEAVES_ROWS_OUT = new Set([
  "filters",
  "reporting · dateRange",
  "reporting · topN",
  "reporting · limit",
]);

function hasOwnFilters(metrics: unknown): boolean {
  return [metrics]
    .flat()
    .some((metric) => isRecord(metric) && readableFilters(metric.filters));
}

/**
 * Whether a row decides which data an insight counts, for the whole result or
 * for one metric. A result can't show what it leaves out, so these lead and
 * are never folded into "2 more".
 */
function leavesRowsOut({ key, before, after }: ChangeDetail): boolean {
  if (LEAVES_ROWS_OUT.has(key) || key.endsWith(" · filters")) return true;
  return key.startsWith("metric")
    ? hasOwnFilters(before) || hasOwnFilters(after)
    : false;
}

const NEW_INSIGHT_KEYS = [
  "filters",
  "source",
  "selectedFields",
  "metrics",
  "joins",
  "sorts",
  "reporting",
];

/** What a new insight is set to, leaving out what it does not use. */
function newInsightDetails(
  definition: Record<string, unknown>,
  names?: ChangeNames,
): ChangeDetail[] {
  const isSet = (value: unknown) =>
    value !== undefined &&
    value !== null &&
    value !== false &&
    !(Array.isArray(value) && value.length === 0) &&
    !(isRecord(value) && Object.keys(value).length === 0);
  return NEW_INSIGHT_KEYS.map((key) => ({
    key,
    before: undefined,
    after: definition[key],
  }))
    .flatMap(settingRows)
    .filter(({ after }) => isSet(after))
    .map((row) => {
      const metrics = row.key === "metrics" ? identifiedItems(row.after) : null;
      return {
        ...row,
        label: row.label ?? changeLabel(row.key),
        note: metrics
          ? metrics.map((metric) => itemSummary(metric, names)).join("; ")
          : readableValue(
              settingKey(row.key),
              redactSecretRefs(row.after),
              names,
            ),
      };
    });
}

function changeRows(node: PreviewDirectNode, names?: ChangeNames): DetailRow[] {
  if (node.before === null || node.change === "noop") return [];

  const { before, proposedDefinition: proposed } = node;
  const dashboardDetails = dashboardItemUpdateDetails(before, proposed);
  if (dashboardDetails !== null) return dashboardDetails;
  const nestedDetails = [
    ["fields", proposed.fieldId],
    ["metrics", proposed.metricId],
    ["joins", proposed.joinIndex],
  ] as const;
  const selectedNestedTargets = nestedDetails.filter(
    ([, target]) => target !== undefined,
  );

  if (selectedNestedTargets.length > 1 && isRecord(proposed.updates)) {
    const label = `one of: ${selectedNestedTargets
      .map(([collection, target]) =>
        nestedTargetLabel(before, collection, target),
      )
      .join(", ")}`;
    return Object.entries(proposed.updates).map(([key, after]) => ({
      key: `${label} — ${key}`,
      before: undefined,
      after,
    }));
  }

  let anyResolved = false;
  const resolvedNestedDetails = selectedNestedTargets.flatMap(
    ([collection, target]) => {
      const details = nestedUpdateDetails(before, proposed, collection, target);
      if (details === null) return [];
      anyResolved = true;
      return details;
    },
  );
  if (anyResolved) return resolvedNestedDetails;

  const fallbackDetails = fallbackUpdateDetails(proposed);
  if (fallbackDetails !== null) return fallbackDetails;

  const canonical = comparableBefore(before);
  const ignoredKeys = new Set([
    "id",
    "nodeId",
    "fieldId",
    "metricId",
    "itemId",
    "dashboardId",
    "joinIndex",
    "sourceItemId",
    "updates",
    // Kept by DashFrame to know which data it holds, not set by anyone.
    "dataFrameId",
    "lastFetchedAt",
    "refreshRevision",
  ]);
  return Object.entries(proposed)
    .filter(([key]) => !ignoredKeys.has(key))
    .map(([key, after]) => {
      if (key === "spec") {
        return {
          key,
          before: isRecord(canonical.options)
            ? canonical.options.spec
            : undefined,
          after,
        };
      }
      let beforeKey = key;
      if (key === "fieldIds") beforeKey = "selectedFields";
      else if (key === "visualizationType") beforeKey = "chartType";
      return { key: beforeKey, before: canonical[beforeKey], after };
    })
    .filter(
      ({ before: beforeValue, after }) => !valuesMatch(beforeValue, after),
    )
    .flatMap((detail) =>
      SUMMARIZED_LIST_KEYS.has(detail.key)
        ? (listItemDetails(detail.key, detail.before, detail.after, names) ?? [
            detail,
          ])
        : [detail],
    );
}
