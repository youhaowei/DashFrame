/** How agents read dates, and how they group them. */
import { canGroupDates } from "@dashframe/engine";
import {
  parseEncoding as parseReference,
  type DateTransform,
  type Field,
  type VisualizationEncoding,
} from "@dashframe/types";

/** The period names an agent uses, and the grouping each one stands for. */
const DATE_GROUPS: Readonly<Record<string, DateTransform>> = {
  day: { kind: "temporal", aggregation: "yearMonthDay" },
  week: { kind: "temporal", aggregation: "yearWeek" },
  month: { kind: "temporal", aggregation: "yearMonth" },
  year: { kind: "temporal", aggregation: "year" },
  month_of_year: { kind: "categorical", groupBy: "monthName" },
  day_of_week: { kind: "categorical", groupBy: "dayOfWeek" },
  quarter_of_year: { kind: "categorical", groupBy: "quarter" },
};
export const DATE_GROUP_NAMES: readonly string[] = Object.keys(DATE_GROUPS);
export const DATE_GROUP_HELP =
  "day, week, month and year keep the timeline (one point per calendar month). month_of_year, day_of_week and quarter_of_year combine every year to compare seasons or weekdays.";

export function dateGroup(value: unknown): DateTransform {
  const group = typeof value === "string" ? DATE_GROUPS[value] : undefined;
  if (!group)
    throw new Error(
      `Dates can be grouped by ${DATE_GROUP_NAMES.join(", ")}, not “${String(value)}”.`,
    );
  return group;
}

export const GROUP_DATES_SCHEMA = {
  type: "string",
  enum: [...DATE_GROUP_NAMES, "none"],
  description: `Adds the metric up per period of the date on x or y, without changing the Insight. ${DATE_GROUP_HELP} none shows every date value by itself.`,
} as const;

/**
 * The encoding with its date axis grouped as asked. An agent that leaves the
 * grouping out is told, because a chart with a point per raw date is what
 * people send back most.
 */
export function groupChartDates(
  encoding: VisualizationEncoding,
  by: unknown,
  output: readonly Field[],
): { encoding: VisualizationEncoding; warnings: string[] } {
  const axis = (["x", "y"] as const).find((channel) => {
    const reference = parseReference(encoding[channel]);
    return (
      reference?.type === "field" &&
      output.some(({ id, type }) => id === reference.id && type === "date")
    );
  });
  const key = axis === "y" ? "yTransform" : "xTransform";
  if (by === undefined) {
    const ungrouped = axis && !encoding[key] && canGroupDates(encoding, axis);
    return {
      encoding,
      warnings: ungrouped
        ? [
            `The chart shows every date value on ${axis} by itself. Set groupDates to add the values up per week or month, or to none if that is what the person asked for.`,
          ]
        : [],
    };
  }
  if (by === "none") {
    const { xTransform: _x, yTransform: _y, ...plain } = encoding;
    return { encoding: plain, warnings: [] };
  }
  const transform = dateGroup(by);
  if (!axis) throw new Error("groupDates needs a date field on x or y.");
  if (!canGroupDates(encoding, axis))
    throw new Error(
      `groupDates needs a metric on ${axis === "x" ? "y" : "x"}, and a color other than the date itself.`,
    );
  return {
    encoding: { ...encoding, [key]: { type: "date", transform } },
    warnings: [],
  };
}

/** A stored timestamp as a date people and agents can read. */
export function isoDate(value: unknown): unknown {
  const date = typeof value === "number" ? new Date(value) : value;
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return value;
  const iso = date.toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
}
