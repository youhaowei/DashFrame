import { ConvexError } from "convex/values";
import { tileOverrideRuns } from "./engine";
import type { Graph } from "./graph";
import type { ArtifactRow, ArtifactTable } from "./model";
import { stable, type Json, type ObjectValue } from "./values";

/**
 * Finds dashboard notes whose conclusion may no longer hold, because a chart
 * they are about now shows something else.
 *
 * A note is about the chart tiles named in its `aboutItemIds`, or about every
 * chart on its dashboard when it names none. Marks live on the dashboard row
 * in `outdatedNotes`, beside the layout rather than in it: a mark written into
 * the layout would make every open draft of that dashboard conflict.
 */

type OutdatedNote = NonNullable<ArtifactRow["outdatedNotes"]>[number];
type Read = (table: ArtifactTable, id: string) => Promise<ArtifactRow | null>;
type ChangedTile = { itemId: string; was: string; now: string };

const objects = (value: Json | undefined): ObjectValue[] =>
  Array.isArray(value)
    ? value.filter(
        (entry): entry is ObjectValue =>
          entry !== null && typeof entry === "object" && !Array.isArray(entry),
      )
    : [];
const object = (value: Json | undefined): ObjectValue =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};
const without = (value: ObjectValue, ...keys: string[]): ObjectValue =>
  Object.fromEntries(
    Object.entries(value).filter(([key]) => !keys.includes(key)),
  );

function sourceOf(insight: ArtifactRow): string {
  const definition = insight.definition ?? {};
  return String(
    object(definition.source).sourceId ?? definition.baseTableId ?? "",
  );
}

/**
 * The parts of an insight that decide its numbers. Names, ids minted on save,
 * and the controls offered to viewers are left out. Sorting counts only when a
 * limit makes it choose which rows remain.
 */
function numbersOf(insight: ArtifactRow, limited = false): ObjectValue {
  const definition = insight.definition ?? {};
  const reporting = object(definition.reporting);
  return {
    source: sourceOf(insight),
    fields: (Array.isArray(definition.selectedFields)
      ? definition.selectedFields.map(String)
      : []
    ).sort(),
    metrics: objects(definition.metrics)
      .map((metric) => without(metric, "name"))
      .sort((a, b) => String(a.id).localeCompare(String(b.id))),
    filters: objects(definition.filters).map((filter) => without(filter, "id")),
    joins: definition.joins ?? [],
    reporting,
    sorts:
      limited || reporting.limit !== undefined ? (definition.sorts ?? []) : [],
  };
}

/** The parts of a chart's encoding that decide what is compared with what. */
function comparisonOf(chart: ArtifactRow): ObjectValue {
  const encoding = object(chart.encoding);
  return Object.fromEntries(
    ["x", "y", "color", "size", "xTransform", "yTransform"].flatMap((key) =>
      encoding[key] === undefined ? [] : [[key, encoding[key]]],
    ),
  );
}

/**
 * Metrics the chart does not draw. Charts share insights, so a metric added
 * for one chart must not count as a change to the others. An encoding that
 * still names columns cannot be matched to metric ids, so nothing is dropped.
 */
function dropUndrawnMetrics(
  numbers: ObjectValue,
  comparison: ObjectValue,
): ObjectValue {
  const channels = ["x", "y", "color", "size"].flatMap(
    (key) => comparison[key] ?? [],
  );
  if (
    !channels.some((value) => String(value).startsWith("metric:")) ||
    !channels.every((value) => /^(field|metric):/.test(String(value)))
  )
    return numbers;
  let used = stable([comparison, without(numbers, "metrics")]);
  const drawn = new Set<ObjectValue>(),
    metrics = objects(numbers.metrics);
  // A calculated metric draws on the metrics its expression names.
  for (let grew = true; grew;) {
    grew = false;
    for (const metric of metrics) {
      const id = String(metric.id);
      // Sorts name a metric by its result column, whose id has underscores.
      if (
        drawn.has(metric) ||
        ![id, id.replaceAll("-", "_")].some((ref) => used.includes(ref))
      )
        continue;
      drawn.add(metric);
      used += stable(metric.expression ?? null);
      grew = true;
    }
  }
  return { ...numbers, metrics: metrics.filter((metric) => drawn.has(metric)) };
}

/**
 * The filters a tile asks for: its own, and those of the controls bound to it.
 * A bound control owns its field, and one left blank clears the insight's
 * filter on it (`computeItemOverrides` in the app).
 */
function tileFilters(dashboard: ArtifactRow, tile: ObjectValue): ObjectValue[] {
  const bound = objects(dashboard.controls ?? undefined).filter(
    (control) =>
      Array.isArray(control.boundInstances) &&
      control.boundInstances.includes(tile.id!),
  );
  return [
    ...objects(object(tile.overrides).filters).filter(
      (filter) => !bound.some((control) => control.field === filter.field),
    ),
    ...bound.map(({ field, defaultValue }): ObjectValue => {
      const blank = defaultValue === undefined || defaultValue === "";
      return {
        field: field!,
        operator: "eq",
        value: blank ? null : defaultValue,
      };
    }),
  ].map((filter) =>
    filter.cleared === true || filter.value === null
      ? { ...filter, value: null, cleared: true }
      : filter,
  );
}

/** The filters, sort and limit of a tile that its insight lets it run. */
async function runningOverrides(
  read: Read,
  dashboard: ArtifactRow,
  tile: ObjectValue,
  insight: ArtifactRow,
) {
  const reader = {
    async get(table: ArtifactTable, id: string) {
      const row = await read(table, id);
      if (!row) throw new Error(`${table} ${id} not found`);
      return row;
    },
  };
  const runs = (kind: string, value: Json) =>
    tileOverrideRuns(reader, insight, { kind, value });
  const overrides = object(tile.overrides);
  const filters: ObjectValue[] = [];
  for (const filter of tileFilters(dashboard, tile))
    if (
      (await runs("filter", filter)) ||
      // The tile sends a boolean as text where the saved filter holds text.
      (typeof filter.value === "boolean" &&
        (await runs("filter", { ...filter, value: String(filter.value) })))
    )
      filters.push(
        filter.cleared
          ? { field: filter.field!, cleared: true }
          : without(filter, "id"),
      );
  const { limit } = overrides;
  // A tile runs the first key only.
  const sorts = objects(overrides.sorts).slice(0, 1);
  return {
    filters,
    limit: limit !== undefined && (await runs("limit", limit)) ? limit : null,
    sorts: sorts.length && (await runs("sorts", sorts)) ? sorts : [],
  };
}

/**
 * What a chart tile shows, as comparable text; null when it cannot be read.
 * A tile shown as a table (`listsAll`) lists every metric.
 */
async function shownBy(
  read: Read,
  dashboard: ArtifactRow,
  tile: ObjectValue,
  listsAll: boolean,
): Promise<string | null> {
  const chart = await read("visualizations", String(tile.visualizationId));
  if (!chart?.insightId) return null;
  const insight = await read("insights", chart.insightId);
  if (!insight) return null;
  const overrides = await runningOverrides(read, dashboard, tile, insight);
  const comparison = comparisonOf(chart);
  const own = numbersOf(insight, overrides.limit !== null);
  const limited =
    overrides.limit !== null || object(own.reporting).limit !== undefined;
  const parents: ObjectValue[] = [];
  const seen = new Set([insight.id]);
  let below = insight;
  while (
    object(below.definition?.source).sourceType === "insight" &&
    !seen.has(sourceOf(below))
  ) {
    const parent = await read("insights", sourceOf(below));
    if (!parent) break;
    seen.add(parent.id);
    parents.push(numbersOf(parent));
    below = parent;
  }
  return stable({
    comparison,
    numbers: listsAll ? own : dropUndrawnMetrics(own, comparison),
    parents,
    overrides: { ...overrides, sorts: limited ? overrides.sorts : [] },
  });
}

function digest(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++)
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return `${text.length}:${(hash >>> 0).toString(16)}`;
}

const isChart = (item: ObjectValue) =>
  item.type === "visualization" && typeof item.visualizationId === "string";

/**
 * Whether a note is about a tile. A note that names no charts and holds only
 * headings is a section title, which states no conclusion.
 */
function isAbout(note: ObjectValue, itemId: string): boolean {
  if (Array.isArray(note.aboutItemIds))
    return note.aboutItemIds.includes(itemId);
  return String(note.content ?? "")
    .split("\n")
    .some((line) => line.trim() && !/^#{1,6}\s/.test(line.trim()));
}

/**
 * Rows of a table for a check that must never refuse the edit it runs beside:
 * a workspace past the scan bound gets no answer instead of an error.
 */
async function scanOrNone(graph: Graph, table: ArtifactTable) {
  try {
    return await graph.scan(table);
  } catch (error) {
    if (error instanceof ConvexError) return [];
    throw error;
  }
}

/** Charts whose own definition, or an insight they are built on, was edited. */
async function editedCharts(
  graph: Graph,
  edited: { table: ArtifactTable; before: ArtifactRow; now: ArtifactRow }[],
): Promise<Set<string>> {
  const charts = new Set<string>(),
    insights = new Set<string>();
  // The controls decide which overrides of a tile run.
  const decides = (insight: ArtifactRow) => [
    numbersOf(insight, true),
    insight.definition?.runtimeControls ?? null,
  ];
  for (const { table, before, now } of edited) {
    if (
      table === "visualizations" &&
      (before.insightId !== now.insightId ||
        stable(comparisonOf(before)) !== stable(comparisonOf(now)))
    )
      charts.add(now.id);
    if (
      table === "insights" &&
      !now.newChart &&
      stable(decides(before)) !== stable(decides(now))
    )
      insights.add(now.id);
  }
  if (!insights.size) return charts;
  const all = await scanOrNone(graph, "insights");
  for (let grew = true; grew;) {
    grew = false;
    for (const insight of all)
      if (!insights.has(insight.id) && insights.has(sourceOf(insight))) {
        insights.add(insight.id);
        grew = true;
      }
  }
  for (const chart of await scanOrNone(graph, "visualizations"))
    if (chart.insightId && insights.has(chart.insightId)) charts.add(chart.id);
  return charts;
}

/**
 * Every dashboard this graph's commands edited or whose charts they changed,
 * with the tiles that now show something else. Tiles added or removed are not
 * changes: no note was written about the first, and the second shows nothing.
 */
async function changedDashboards(
  graph: Graph,
): Promise<{ before: ArtifactRow; now: ArtifactRow; tiles: ChangedTile[] }[]> {
  const edited: {
    table: ArtifactTable;
    before: ArtifactRow;
    now: ArtifactRow;
  }[] = [];
  for (const { table, id, value } of await graph.changes()) {
    if (!["insights", "visualizations", "dashboards"].includes(table)) continue;
    const before = value && (await graph.baseline(table, id));
    if (value && before) edited.push({ table, before, now: value });
  }
  if (!edited.length) return [];
  const charts = await editedCharts(graph, edited);
  const dashboards = new Map(
    edited
      .filter(({ table }) => table === "dashboards")
      .map(({ now }) => [now.id, now]),
  );
  if (charts.size)
    for (const row of await scanOrNone(graph, "dashboards"))
      if (
        row.layout?.some(
          (item) => isChart(item) && charts.has(String(item.visualizationId)),
        )
      )
        dashboards.set(row.id, row);

  // An insight another person has not finished is hidden, and reads as absent.
  const readable =
    (read: (table: ArtifactTable, id: string) => Promise<unknown>): Read =>
    async (table, id) => {
      try {
        return ((await read(table, id)) as ArtifactRow | undefined) ?? null;
      } catch (error) {
        if (error instanceof ConvexError) return null;
        throw error;
      }
    };
  const readBefore = readable((table, id) => graph.baseline(table, id)),
    readNow = readable((table, id) => graph.find(table, id));

  const out = [];
  for (const now of dashboards.values()) {
    const before = await graph.baseline("dashboards", now.id);
    if (!before) continue;
    const tiles: ChangedTile[] = [];
    if (now.layout?.some((item) => item.type === "markdown"))
      for (const tile of now.layout.filter(isChart)) {
        const old = before.layout?.find((item) => item.id === tile.id);
        if (!old || !isChart(old)) continue;
        // Switching a tile between chart and table redraws the same numbers,
        // so both sides are read the way the tile was shown before.
        const listsAll = old.view === "table";
        const was = await shownBy(readBefore, before, old, listsAll),
          is = await shownBy(readNow, now, tile, listsAll);
        if (was === null || is === null || was === is) continue;
        tiles.push({
          itemId: String(tile.id),
          was: digest(was),
          now: digest(is),
        });
      }
    out.push({ before, now, tiles });
  }
  return out;
}

/** A note as it stood before, when its text has not been rewritten since. */
function unchangedNote(before: ArtifactRow, note: ObjectValue): boolean {
  const old = before.layout?.find((item) => item.id === note.id);
  return !!old && old.type === "markdown" && old.content === note.content;
}

/**
 * Update the marks of every dashboard this graph is about to write. A rewritten
 * note loses its marks, and a chart put back as it was takes its mark with it.
 */
export async function markOutdatedNotes(graph: Graph): Promise<void> {
  for (const { before, now, tiles } of await changedDashboards(graph)) {
    const marks = new Map(
      (now.outdatedNotes ?? []).map((mark) => [mark.noteId, mark.charts]),
    );
    for (const note of now.layout ?? []) {
      if (note.type !== "markdown") continue;
      const noteId = String(note.id);
      if (!unchangedNote(before, note)) {
        // A note put back by Undo has no earlier text to compare, so it keeps
        // the marks it was removed with.
        if (before.layout?.some((item) => item.id === note.id))
          marks.delete(noteId);
        continue;
      }
      let charts = (marks.get(noteId) ?? []).filter((chart) =>
        isAbout(note, chart.itemId),
      );
      for (const tile of tiles) {
        if (!isAbout(note, tile.itemId)) continue;
        const was =
          charts.find((chart) => chart.itemId === tile.itemId)?.was ?? tile.was;
        charts = charts.filter((chart) => chart.itemId !== tile.itemId);
        if (was !== tile.now)
          charts.push({ itemId: tile.itemId, was, shows: tile.now });
      }
      if (charts.length) marks.set(noteId, charts);
      else marks.delete(noteId);
    }
    const next: OutdatedNote[] = [...marks].map(([noteId, charts]) => ({
      noteId,
      charts,
    }));
    if (stable(next) === stable(now.outdatedNotes ?? [])) continue;
    const row = await graph.get("dashboards", now.id);
    if (next.length) row.outdatedNotes = next;
    else delete row.outdatedNotes;
  }
}

/** The notes these commands would leave behind, for review before publishing. */
export async function previewOutdatedNotes(graph: Graph) {
  const out = [];
  for (const { before, now, tiles } of await changedDashboards(graph))
    for (const note of now.layout ?? []) {
      if (note.type !== "markdown" || !unchangedNote(before, note)) continue;
      const chartNames: string[] = [];
      for (const tile of tiles) {
        if (!isAbout(note, tile.itemId)) continue;
        // Publishing puts this chart back as the note describes it.
        const marked = now.outdatedNotes
          ?.find((mark) => mark.noteId === note.id)
          ?.charts.find((chart) => chart.itemId === tile.itemId);
        if (marked?.was === tile.now) continue;
        const item = now.layout!.find((entry) => entry.id === tile.itemId)!;
        const chart = await graph.find(
          "visualizations",
          String(item.visualizationId),
        );
        if (chart) chartNames.push(chart.name);
      }
      if (chartNames.length)
        out.push({
          dashboardId: now.id,
          dashboardName: now.name,
          noteId: String(note.id),
          content: String(note.content ?? ""),
          chartNames: [...new Set(chartNames)],
        });
    }
  return out;
}

/** Marks as the app reads them: only notes and chart tiles still in place. */
export function publicOutdatedNotes(row: ArtifactRow) {
  const present = new Set(row.layout?.map((item) => String(item.id)));
  const notes = (row.outdatedNotes ?? []).flatMap((mark) => {
    const charts = mark.charts
      .filter(({ itemId }) => present.has(itemId))
      .map(({ itemId, shows }) => ({ itemId, shows }));
    return present.has(mark.noteId) && charts.length
      ? [{ noteId: mark.noteId, charts }]
      : [];
  });
  return notes.length ? notes : undefined;
}
