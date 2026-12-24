/**
 * Whether a report tile names the insight its chart came from.
 *
 * The "from …" line helps a reader only when it adds something: a name the
 * author chose that the tile title does not already carry. A title that
 * contains the insight name as a whole phrase repeats it ("US" inside
 * "Customers" does not), and an insight still named after its
 * source table (with or without a de-duplication suffix such as "orders (2)")
 * exposes an internal default rather than a choice.
 */
export function tileProvenance(
  title: string,
  insightName: string | undefined,
  sourceName: string | undefined,
): string | null {
  const name = insightName?.trim();
  if (!name) return null;
  const normalize = (value: string) =>
    value.trim().toLocaleLowerCase().replace(/\s+/g, " ");
  if (containsPhrase(normalize(title), normalize(name))) return null;
  if (sourceName) {
    const base = normalize(name)
      .replace(/\(\d+\)$/, "")
      .trimEnd();
    if (base === normalize(sourceName)) return null;
  }
  return name;
}

/** True when `phrase` appears in `text` bounded by non-word characters. */
function containsPhrase(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`,
    "u",
  ).test(text);
}

/**
 * What a report tile's source pill names: the table the chart's question reads,
 * qualified so it never claims less than the chart draws on. A question built
 * on another question names that question (its root table is an internal
 * detail); a question with joins names its table plus what it joins.
 */
export function tileSourceLabel(
  insight:
    | {
        source: { sourceType: string; sourceId: string };
        joins?: ReadonlyArray<{ rightTableId: string }>;
      }
    | undefined,
  insights: ReadonlyArray<{ id: string; name: string }>,
  dataTables: ReadonlyArray<{ id: string; name: string }>,
): string | undefined {
  if (!insight) return undefined;
  const { sourceType, sourceId } = insight.source;
  const base =
    sourceType === "insight"
      ? insights.find((candidate) => candidate.id === sourceId)?.name
      : dataTables.find((table) => table.id === sourceId)?.name;
  if (!base) return undefined;
  const joins = insight.joins ?? [];
  if (joins.length === 0) return base;
  if (joins.length === 1) {
    const joined = dataTables.find(
      (table) => table.id === joins[0]!.rightTableId,
    )?.name;
    if (joined) return `${base} + ${joined}`;
  }
  return `${base} + ${joins.length} join${joins.length === 1 ? "" : "s"}`;
}

/**
 * How many rows the chart draws: the row count of the frame the chart itself
 * renders (its regrouped presentation when it has one, else the question's
 * result). Unknown, and so not shown, while that frame loads or fails, when
 * required axes are not set (so no marks are drawn), or when the chart drops
 * the result's total rows (only its detail rows are drawn).
 */
export function chartedRowCount(chartFrame: {
  isReady: boolean;
  error: unknown;
  totalCount: number;
  detailRowsOnly: boolean;
  /** The chart has too many marks, so a notice stands in for it. */
  tooDense?: boolean;
  hasRequiredEncoding: boolean;
}): number | undefined {
  if (
    !chartFrame.isReady ||
    chartFrame.error ||
    chartFrame.detailRowsOnly ||
    chartFrame.tooDense ||
    !chartFrame.hasRequiredEncoding
  )
    return undefined;
  return chartFrame.totalCount;
}
