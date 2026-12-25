/** How a chart writes one value, in labels and on hover. */
import { formatMeasureValue } from "@dashframe/engine";
import type { ChannelTransform, MeasureFormat } from "@dashframe/types";

/** Shorter numbers are clear enough written out. */
const COMPACT_FROM = 10_000;
const DAY = 86_400_000;

/** A number as report tables write it. */
export function valueText(value: number, format?: MeasureFormat): string {
  return formatMeasureValue(value, format);
}

/** The same number short enough to sit on a mark: "$48.2K". */
export function compactValueText(
  value: number,
  format?: MeasureFormat,
  decimals = 1,
): string {
  if (Math.abs(value) < COMPACT_FROM || format?.style === "percent")
    return valueText(value, format);
  const compact = new Intl.NumberFormat("en-US", {
    notation: "compact",
    maximumFractionDigits: decimals,
  });
  if (format?.style !== "currency") return compact.format(value);
  // Borrow the symbol from the full text, so both name the currency alike.
  const [symbol = ""] =
    /^[^\d-]+/.exec(valueText(Math.abs(value), format)) ?? [];
  const sign = value < 0 ? "-" : "";
  return `${sign}${symbol}${compact.format(Math.abs(value))}`;
}

/** Writes dates no finer than the values they come from. */
function dateText(
  dates: Date[],
  transform: ChannelTransform | undefined,
): (date: Date) => string {
  const grain =
    transform?.transform.kind === "temporal"
      ? transform.transform.aggregation
      : undefined;
  const distinct = new Set(dates.map((date) => date.getTime())).size;
  const all = (test: (date: Date) => boolean) => dates.every(test);
  // A report groups dates in SQL, so the grain may show only in the values.
  const isMonthly =
    grain === "yearMonth" ||
    (!grain &&
      distinct > 1 &&
      all((date) => date.getUTCDate() === 1 && date.getTime() % DAY === 0));
  const isYearly =
    grain === "year" ||
    (!grain && isMonthly && all((date) => date.getUTCMonth() === 0));
  let options: Intl.DateTimeFormatOptions = {
    dateStyle: "medium",
    timeStyle: all((date) => date.getTime() % 60_000 === 0)
      ? "short"
      : "medium",
  };
  if (isYearly) options = { year: "numeric" };
  else if (isMonthly) options = { month: "short", year: "numeric" };
  else if (all((date) => date.getTime() % DAY === 0))
    options = { dateStyle: "medium" };
  const formatter = new Intl.DateTimeFormat("en-US", {
    ...options,
    timeZone: "UTC",
  });
  return (date) =>
    grain === "yearWeek"
      ? `Week of ${formatter.format(date)}`
      : formatter.format(date);
}

/** Writes any value of one column: a category, a date or a number. */
export function columnText(
  values: unknown[],
  transform?: ChannelTransform,
  format?: MeasureFormat,
): (value: unknown) => string {
  const dates = values.filter((value) => value instanceof Date);
  const date = dates.length > 0 ? dateText(dates, transform) : undefined;
  return (value) => {
    if (value == null) return "No value";
    if (value instanceof Date) return date?.(value) ?? value.toISOString();
    if (typeof value === "number") return valueText(value, format);
    return String(value) || "(Empty)";
  };
}
