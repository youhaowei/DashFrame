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
