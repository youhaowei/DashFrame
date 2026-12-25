import type { Field } from "@dashframe/engine";
import {
  inferStringColumnType,
  isIsoMonth,
  parseStringValueByType,
} from "@dashframe/engine";

/**
 * How a file from the wild writes its values. Exports carry money signs,
 * grouped digits, percentages and local dates; each is read only when every
 * value in the column agrees, so a column is never half converted.
 */
export interface ReadingHints {
  /** `1.240,50` means 1240.5. Only files not separated by commas write this. */
  decimalComma: boolean;
  /** Reads `03/04/2026` as 3 April when the file itself does not settle it. */
  dayFirst: boolean;
}

export interface ColumnReader {
  type: Field["type"];
  read: (raw: string | undefined) => unknown;
}

/** What exports write in a number or date column that has no value there. */
const NO_VALUE = new Set(["n/a", "#n/a", "na", "null", "-", "–", "—"]);

const LONGEST_NO_VALUE = 4;

const isBlank = (raw: string | undefined): boolean =>
  raw === undefined || raw.trim() === "";
// Every cell passes here, several times; the length settles nearly all of them.
const isNoValue = (raw: string): boolean => {
  const text = raw.trim();
  return text.length <= LONGEST_NO_VALUE && NO_VALUE.has(text.toLowerCase());
};

// ---------------------------------------------------------------- numbers

const CURRENCY = /[$€£¥₹₩₽฿₫₺₴₪]/g;
const POINT_NUMBER = /^(?:\d+|\d{1,3}(?:,\d{3})+)?(?:\.\d+)?$/;
const COMMA_NUMBER = /^(?:\d+|\d{1,3}(?:[. \u00a0\u202f]\d{3})+)?(?:,\d+)?$/;
/** A digit-only code: `00123` is a postcode and not the number 123. */
const LEADING_ZERO = /^[+-]?0\d/;

/** Digits a double cannot hold would change on import, as long ids do. */
function keepsItsDigits(raw: string, value: number): boolean {
  return !/^\s*[+-]?\d+\s*$/.test(raw) || Number.isSafeInteger(value);
}

function readPlainNumber(raw: string): number | undefined {
  const value = Number(raw);
  if (Number.isNaN(value) || LEADING_ZERO.test(raw.trim())) return undefined;
  return keepsItsDigits(raw, value) ? value : undefined;
}

/** `$1,240.50`, `(1,200)`, `1.240,50 €`, `12.5%`. Percentages become 0.125. */
function readWrittenNumber(
  raw: string,
  decimalComma: boolean,
): number | undefined {
  let text = raw.trim();
  let sign = 1;
  if (/^\(.*\)$/.test(text)) {
    sign = -1;
    text = text.slice(1, -1);
  }
  const percent = text.endsWith("%");
  if (percent) text = text.slice(0, -1);
  text = text.replace(CURRENCY, "").trim();
  if (/^[+\-−]/.test(text)) {
    if (!text.startsWith("+")) sign = -sign;
    text = text.slice(1).trim();
  }
  if (!/\d/.test(text) || LEADING_ZERO.test(text)) return undefined;
  if (!(decimalComma ? COMMA_NUMBER : POINT_NUMBER).test(text))
    return undefined;
  const digits = decimalComma
    ? text.replace(/[. \u00a0\u202f]/g, "").replace(",", ".")
    : text.replace(/,/g, "");
  const value = Number(digits);
  if (!keepsItsDigits(digits, value)) return undefined;
  // Shifting the decimal point in text keeps 7% at 0.07.
  return sign * (percent ? Number(`${digits}e-2`) : value) || 0;
}

/** One kind of money or percentage per column; `$5` and `€5` do not add up. */
function sharesOneUnit(values: string[]): boolean {
  const units = new Set<string>();
  for (const value of values) {
    const unit =
      (value.match(CURRENCY)?.join("") ?? "") +
      (value.trim().endsWith("%") ? "%" : "");
    if (unit) units.add(unit);
    if (units.size > 1 || unit.length > 1) return false;
  }
  // A bare number among percentages could be 12 or 0.12.
  return !units.has("%") || values.every((value) => value.includes("%"));
}

// ------------------------------------------------------------------ dates

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const MONTH_NAME =
  "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const TIME =
  "(?:(?:T|,?\\s+)(\\d{1,2}):(\\d{2})(?::(\\d{2})(?:\\.(\\d{1,3})\\d*)?)?(?:\\s*([ap])\\.?m\\.?)?)?";

type DateParts = [year: string, month: string, day: string];

interface DateShape {
  pattern: RegExp;
  parts: (match: RegExpExecArray) => DateParts;
}

const YEAR_FIRST: DateShape = {
  pattern: new RegExp(`^(\\d{4})([-/.])(\\d{1,2})\\2(\\d{1,2})${TIME}$`, "i"),
  parts: (m) => [m[1]!, m[3]!, m[4]!],
};
const NUMERIC = new RegExp(
  `^(\\d{1,2})([-/.])(\\d{1,2})\\2(\\d{4}|\\d{2})${TIME}$`,
  "i",
);
const MONTH_FIRST: DateShape = {
  pattern: NUMERIC,
  parts: (m) => [m[4]!, m[1]!, m[3]!],
};
const DAY_FIRST: DateShape = {
  pattern: NUMERIC,
  parts: (m) => [m[4]!, m[3]!, m[1]!],
};
const NAMED: DateShape[] = [
  {
    pattern: new RegExp(
      `^${MONTH_NAME}\\s+(\\d{1,2}),?\\s+(\\d{4})${TIME}$`,
      "i",
    ),
    parts: (m) => [m[3]!, m[1]!, m[2]!],
  },
  {
    pattern: new RegExp(
      `^(\\d{1,2})[\\s-]${MONTH_NAME}[\\s-](\\d{4}|\\d{2})${TIME}$`,
      "i",
    ),
    parts: (m) => [m[3]!, m[2]!, m[1]!],
  },
  {
    pattern: new RegExp(`^${MONTH_NAME}\\s+(\\d{4})()()()()()$`, "i"),
    parts: (m) => [m[2]!, m[1]!, "1"],
  },
];

function fullYear(written: string): number {
  const year = Number(written);
  if (written.length > 2) return year;
  return year < 70 ? 2000 + year : 1900 + year;
}

/** The time groups are the last five of every shape. */
function readClock(match: RegExpExecArray): number | undefined {
  const [hour, minute, second, fraction, half] = match.slice(-5);
  if (!hour) return 0;
  let hours = Number(hour);
  if (half) {
    if (hours < 1 || hours > 12) return undefined;
    hours = (hours % 12) + (half.toLowerCase() === "p" ? 12 : 0);
  }
  if (hours > 23 || Number(minute) > 59 || Number(second ?? 0) > 59)
    return undefined;
  return (
    ((hours * 60 + Number(minute)) * 60 + Number(second ?? 0)) * 1000 +
    Number((fraction ?? "").padEnd(3, "0"))
  );
}

/** The written calendar value in UTC, so no timezone can move the day. */
function readDate(raw: string, shape: DateShape): Date | undefined {
  const match = shape.pattern.exec(raw.trim());
  if (!match) return undefined;
  const [yearText, monthText, dayText] = shape.parts(match);
  // `1.2.10` and `1-2-10` are versions and codes more often than dates.
  if (yearText.length === 2 && /^\d+[-.]\d/.test(match[0])) return undefined;
  const named = MONTHS.indexOf(monthText.slice(0, 3).toLowerCase());
  const month = named === -1 ? Number(monthText) - 1 : named;
  const year = fullYear(yearText);
  const day = Number(dayText);
  const clock = readClock(match);
  const date = new Date(Date.UTC(year, month, day));
  if (
    clock === undefined ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day
  )
    return undefined;
  return new Date(date.getTime() + clock);
}

/** The shapes to try, most certain first. A dotted date is day first. */
function dateShapes(values: string[], dayFirst: boolean): DateShape[] {
  const dotted = values.some((value) => /^\s*\d{1,2}\./.test(value));
  if (dotted) return [YEAR_FIRST, DAY_FIRST];
  return dayFirst
    ? [YEAR_FIRST, DAY_FIRST, MONTH_FIRST, ...NAMED]
    : [YEAR_FIRST, MONTH_FIRST, DAY_FIRST, ...NAMED];
}

// ------------------------------------------------------- ISO, as before

const ZONELESS_ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const ISO_OFFSET = /[+-]\d{2}:?\d{2}$/;

function isValidIsoDate(raw: string): boolean {
  if (!ISO_DATE.test(raw)) return false;
  const year = Number(raw.slice(0, 4));
  const month = Number(raw.slice(5, 7));
  const day = Number(raw.slice(8));
  const isLeapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days =
    month === 2 && !isLeapYear ? 28 : (DAYS_IN_MONTH[month - 1] ?? 0);
  return day >= 1 && day <= days;
}

function isValidZonelessIsoDateTime(raw: string): boolean {
  if (!ZONELESS_ISO_DATE_TIME.test(raw)) return false;
  const separatorIndex = raw.search(/[T ]/);
  const [hour, minute, second = "0"] = raw.slice(separatorIndex + 1).split(":");
  return (
    isValidIsoDate(raw.slice(0, separatorIndex)) &&
    Number(hour) <= 23 &&
    Number(minute) <= 59 &&
    Number(second) < 60
  );
}

function isIsoDateOrDateTime(raw: string): boolean {
  if (ISO_DATE.test(raw)) return isValidIsoDate(raw);
  if (ZONELESS_ISO_DATE_TIME.test(raw)) return isValidZonelessIsoDateTime(raw);
  const zoneless = raw.endsWith("Z")
    ? raw.slice(0, -1)
    : raw.replace(ISO_OFFSET, "");
  return zoneless !== raw && isValidZonelessIsoDateTime(zoneless);
}

function readIsoDate(raw: string): unknown {
  return parseStringValueByType(
    ZONELESS_ISO_DATE_TIME.test(raw) ? `${raw.replace(" ", "T")}Z` : raw,
    "date",
  );
}

// ---------------------------------------------------------------- columns

const TEXT: ColumnReader = {
  type: "string",
  read: (raw) => (raw === undefined || raw === "" ? null : raw),
};

function reader(
  type: Field["type"],
  readValue: (raw: string) => unknown,
): ColumnReader {
  return {
    type,
    read: (raw) =>
      raw === undefined || isBlank(raw) || isNoValue(raw)
        ? null
        : (readValue(raw) ?? null),
  };
}

function numberReader(
  values: string[],
  hints: ReadingHints,
): ColumnReader | undefined {
  // Settle the file's own notation first: in a decimal-comma file `1.240` is
  // 1240, while a column that also holds `1.5` can only be plain numbers.
  if (
    hints.decimalComma &&
    values.every((raw) => readWrittenNumber(raw, true) !== undefined) &&
    sharesOneUnit(values)
  )
    return reader("number", (raw) => readWrittenNumber(raw, true));
  if (values.every((raw) => readPlainNumber(raw) !== undefined))
    return reader("number", readPlainNumber);
  if (
    values.every((raw) => readWrittenNumber(raw, false) !== undefined) &&
    sharesOneUnit(values)
  )
    return reader("number", (raw) => readWrittenNumber(raw, false));
  return undefined;
}

/** Decides one column's type from all of its values, and how to read them. */
export function readColumn(
  raws: (string | undefined)[],
  hints: ReadingHints,
): ColumnReader {
  const written = raws.filter((raw): raw is string => !isBlank(raw));
  if (written.length === 0) return { ...TEXT, type: "unknown" };
  const values = written.filter((raw) => !isNoValue(raw));
  if (values.length === 0) return TEXT;

  // `2024-01` reads as a month only when every value is one.
  if (values.every(isIsoMonth) || values.every(isIsoDateOrDateTime))
    return reader("date", readIsoDate);
  const numbers = numberReader(values, hints);
  if (numbers) return numbers;
  // A placeholder says nothing about a yes/no column, so it stays readable.
  if (written.every((raw) => inferStringColumnType(raw) === "boolean"))
    return reader("boolean", (raw) => parseStringValueByType(raw, "boolean"));
  const shape = dateShapes(values, hints.dayFirst).find((candidate) =>
    values.every((raw) => readDate(raw, candidate) !== undefined),
  );
  return shape ? reader("date", (raw) => readDate(raw, shape)) : TEXT;
}

/**
 * Reads what the whole file gives away: one `31/12/2026` settles the order of
 * day and month for its other columns too. Otherwise the reader's own locale
 * decides, as it does in a spreadsheet.
 */
export function readingHints(
  columns: (string | undefined)[][],
  delimiter: string,
  localeDayFirst: boolean = localeWritesDayFirst(),
): ReadingHints {
  const all = columns.map((raws) =>
    raws.filter((raw): raw is string => !isBlank(raw) && !isNoValue(raw!)),
  );
  const decimalComma =
    delimiter !== "," &&
    // Only a column of such numbers counts; `1,2` in a notes column does not.
    all.some(
      (values) =>
        values.some((raw) => /,(?:\d{1,2}|\d{4,})\D*$/.test(raw)) &&
        values.every((raw) => readWrittenNumber(raw, true) !== undefined) &&
        sharesOneUnit(values),
    );
  const fits = (values: string[], shape: DateShape) =>
    values.length > 0 &&
    values.every((raw) => readDate(raw, shape) !== undefined);
  for (const values of all) {
    // Most columns are settled by their first value; only dates read on.
    if (!values[0] || !NUMERIC.test(values[0].trim())) continue;
    const day = fits(values, DAY_FIRST);
    if (day !== fits(values, MONTH_FIRST))
      return { decimalComma, dayFirst: day };
  }
  return { decimalComma, dayFirst: localeDayFirst || decimalComma };
}

function localeWritesDayFirst(): boolean {
  const order = new Intl.DateTimeFormat()
    .formatToParts(new Date())
    .map((part) => part.type);
  return order.indexOf("day") < order.indexOf("month");
}
