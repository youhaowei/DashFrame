import type { DateGrain } from "@dashframe/types";

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/**
 * Label a calendar bucket the way chart axes do: "Jan 2025" for a month,
 * "2025 Q1", "2025", and "Jan 6, 2025" for a day or the Monday a week starts.
 * Buckets are UTC, matching how reports group them. Returns null for a value
 * that is not a date.
 */
export function formatDateGrainLabel(
  value: unknown,
  grain: DateGrain,
): string | null {
  if (
    typeof value !== "number" &&
    typeof value !== "string" &&
    !(value instanceof Date)
  )
    return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  if (grain === "year") return String(year);
  if (grain === "quarter") return `${year} Q${Math.floor(month / 3) + 1}`;
  if (grain === "month") return `${MONTHS[month]} ${year}`;
  return `${MONTHS[month]} ${date.getUTCDate()}, ${year}`;
}
