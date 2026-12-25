/** What a worksheet cell can hold once read. */
type Cell = string | number | boolean | Date | null;

export interface Sheet {
  name: string;
  /** Header first, then data, written as text like a delimited file. */
  rows: string[][];
}

/**
 * Reads the sheets of an `.xlsx` workbook that hold a table. The reader is
 * loaded here so that only people who import a workbook download it.
 */
export async function readWorkbook(bytes: ArrayBuffer): Promise<Sheet[]> {
  // The single-thread build: the app's content policy blocks the workers that
  // the default build starts from generated code.
  const { default: readExcelFile } =
    await import("read-excel-file/universal-single-thread");
  let sheets: { sheet: string; data: unknown[][] }[];
  try {
    sheets = await readExcelFile(bytes);
  } catch {
    throw new Error(
      "Couldn't read this Excel file. If it needs a password to open, save a copy without one and import that.",
    );
  }
  return sheets
    .map(({ sheet, data }) => ({
      name: sheet,
      rows: tableRows(data as Cell[][]),
    }))
    .filter(({ rows }) => rows.length > 1);
}

function cellText(cell: Cell | undefined): string {
  if (cell === null || cell === undefined) return "";
  if (!(cell instanceof Date)) return String(cell);
  if (Number.isNaN(cell.getTime())) return "";
  const iso = cell.toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
}

const isFilled = (cell: Cell | undefined) => cellText(cell) !== "";
const filledCells = (row: Cell[]) => row.filter(isFilled);

/**
 * Whether the first row is a title above the headings. A heading row can hold
 * a single name too, so the next row must itself read as headings: text only,
 * with data below it.
 */
function startsWithTitle(rows: Cell[][]): boolean {
  const [first, second] = rows;
  if (!first || !second || rows.length < 3) return false;
  const headings = filledCells(second);
  return (
    filledCells(first).length === 1 &&
    headings.length > 1 &&
    headings.every((cell) => typeof cell === "string")
  );
}

/**
 * Drops what people put around a table: a title line above the headings, and
 * columns that are empty from top to bottom.
 */
function tableRows(data: Cell[][]): string[][] {
  const rows = data.filter((row) => row.some(isFilled));
  const table = startsWithTitle(rows) ? rows.slice(1) : rows;
  const width = table.reduce((most, row) => Math.max(most, row.length), 0);
  const kept = Array.from({ length: width }, (_, index) => index).filter(
    (index) => table.some((row) => isFilled(row[index])),
  );
  return table.map((row) => kept.map((index) => cellText(row[index])));
}
