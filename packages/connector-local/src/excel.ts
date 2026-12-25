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

/**
 * Drops what people put around a table: a title line above the headings, and
 * columns that are empty from top to bottom.
 */
function tableRows(data: Cell[][]): string[][] {
  const rows = data
    .map((row) => row.map(cellText))
    .filter((row) => row.some((cell) => cell !== ""));
  const filled = (row: string[]) => row.filter((cell) => cell !== "").length;
  const widest = rows.reduce((most, row) => Math.max(most, filled(row)), 0);
  const start = widest > 2 ? rows.findIndex((row) => filled(row) > 1) : 0;
  const table = rows.slice(start);

  const width = table.reduce((most, row) => Math.max(most, row.length), 0);
  const kept = Array.from({ length: width }, (_, index) => index).filter(
    (index) => table.some((row) => (row[index] ?? "") !== ""),
  );
  return table.map((row) => kept.map((index) => row[index] ?? ""));
}
