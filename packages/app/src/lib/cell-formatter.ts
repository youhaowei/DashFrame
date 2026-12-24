import type { ColumnType } from "@dashframe/types";
import { formatDateValue, formatNumeric } from "@dashframe/ui";

/**
 * Format a cell value based on the column's declared type.
 *
 * Keys off the column's ColumnType, NOT the JS runtime type of the value.
 * This is deliberate: date columns carry epoch-millisecond numbers from DuckDB
 * and must be formatted by type declaration, not by `typeof value`.
 *
 * Supported types:
 * - "date" → human-readable UTC calendar date
 * - numbers → float noise stripped (`42153.04999999998` → `42153.05`);
 *   integers such as ids and years stay exactly as stored
 * - everything else → default string coercion (null/undefined → "—")
 */
export function formatCellValue(value: unknown, type: ColumnType): string {
  if (value === null || value === undefined) return "—";

  if (type === "date") {
    return formatDateValue(value) ?? "—";
  }

  if (typeof value === "number") return formatNumeric(value);
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

const grouped = new Intl.NumberFormat("en-US", { maximumFractionDigits: 15 });

/**
 * A metric value with thousands separators: `28800` → `28,800`. For metrics
 * only — a plain number column may hold ids or years, where separators mislead.
 * A metric over dates (the latest order) keeps its date form.
 */
export function formatMetricValue(value: unknown, type: ColumnType): string {
  if (type !== "number" || typeof value !== "number" || !Number.isFinite(value))
    return formatCellValue(value, type);
  const text = formatNumeric(value);
  // Exponent forms have nothing to group.
  return /e/i.test(text) ? text : grouped.format(Number(text));
}

/**
 * A formatter that gives every number in a column the same number of
 * decimals — the most any of `values` needs once float noise is stripped,
 * capped at `maxDecimals` — so a column of amounts lines up on its decimal
 * point (`12.50`, `3.25`, `100.00`). Undefined when every value is whole,
 * since integers (ids, years, counts) keep their default form.
 */
export function columnDecimalFormatter(
  values: Iterable<unknown>,
  maxDecimals = 4,
): ((value: unknown) => string) | undefined {
  let decimals = 0;
  for (const value of values) {
    if (typeof value !== "number" || Number.isInteger(value)) continue;
    const text = formatNumeric(value);
    // Exponent forms and non-finite values carry no comparable decimals.
    if (!/^-?\d+\.\d+$/.test(text)) continue;
    decimals = Math.max(decimals, text.length - text.indexOf(".") - 1);
    if (decimals >= maxDecimals) {
      decimals = maxDecimals;
      break;
    }
  }
  if (decimals === 0) return undefined;
  return (value) => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return formatCellValue(value, "number");
    }
    const normalized = formatNumeric(value);
    // Keep scientific notation when the value is exponential or fixed padding
    // would erase a small nonzero magnitude (e.g. `1e-7` → `0.0000`).
    if (/[eE]/.test(normalized)) return normalized;
    const normalizedNumber = Number(normalized);
    const fixed = Object.is(normalizedNumber, -0)
      ? (0).toFixed(decimals)
      : normalizedNumber.toFixed(decimals);
    if (value !== 0 && Number(fixed) === 0) return normalized;
    return fixed;
  };
}
