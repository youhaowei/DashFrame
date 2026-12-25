/**
 * CSV Parser - Handles CSV text parsing into 2D string arrays.
 *
 * This is a utility function used by connectors to parse CSV file content.
 * Handles quoted fields, escaped quotes, and various line endings.
 */

const DELIMITERS = [",", ";", "\t", "|"] as const;
const SAMPLE_LENGTH = 32_768;

/** Excel can name the separator on a first line of its own, as `sep=;`. */
const SEPARATOR_LINE = /^sep=(.)\r?\n/i;

/**
 * Finds what separates the values: the candidate that splits the first lines
 * into the most columns, evenly.
 */
export function detectDelimiter(text: string): string {
  const named = SEPARATOR_LINE.exec(text)?.[1];
  if (named) return named;

  const sample = text.slice(0, SAMPLE_LENGTH);
  let best = ",";
  let bestScore = 0;
  for (const delimiter of DELIMITERS) {
    const rows = parseCSV(sample, delimiter);
    // The sample may stop in the middle of its last row.
    if (sample.length < text.length && rows.length > 1) rows.pop();
    const width = rows[0]?.length ?? 1;
    const agreeing = rows.filter((row) => row.length === width).length;
    const score = (width - 1) * (agreeing / rows.length);
    if (score > bestScore) {
      best = delimiter;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Parse CSV text into a 2D array of strings.
 * Handles quoted fields, escaped quotes, and various line endings (CRLF, LF, CR).
 *
 * @param text - Raw CSV text content
 * @param delimiter - What separates the values; a comma unless given
 * @returns 2D array where first row is headers, subsequent rows are data
 *
 * @example
 * ```typescript
 * const text = 'name,age\n"Alice",30\nBob,25';
 * const rows = parseCSV(text);
 * // [['name', 'age'], ['Alice', '30'], ['Bob', '25']]
 * ```
 */
// oxlint-disable-next-line sonarjs/cognitive-complexity -- State machine parser inherently complex; extracting helpers would hurt readability
export function parseCSV(source: string, delimiter = ","): string[][] {
  const text = source.replace(SEPARATOR_LINE, "");
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const nextChar = text[i + 1];

    if (inQuotes) {
      if (char === '"') {
        if (nextChar === '"') {
          // Escaped quote - add single quote and skip the second quote
          currentField += '"';
          // oxlint-disable-next-line sonarjs/updated-loop-counter -- Intentional: skip second quote, then continue skips rest of iteration
          i++;
          continue;
        } else {
          // End of quoted field
          inQuotes = false;
        }
      } else {
        currentField += char;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
      } else if (char === delimiter) {
        currentRow.push(currentField);
        currentField = "";
      } else if (char === "\r" && nextChar === "\n") {
        // Windows line ending
        currentRow.push(currentField);
        if (currentRow.some((f) => f !== "")) {
          rows.push(currentRow);
        }
        currentRow = [];
        currentField = "";
        // oxlint-disable-next-line sonarjs/updated-loop-counter -- Intentional: skip \n in CRLF line ending
        i++;
      } else if (char === "\n" || char === "\r") {
        // Unix or old Mac line ending
        currentRow.push(currentField);
        if (currentRow.some((f) => f !== "")) {
          rows.push(currentRow);
        }
        currentRow = [];
        currentField = "";
      } else {
        currentField += char;
      }
    }
  }

  // Don't forget the last field/row
  if (currentField || currentRow.length > 0) {
    currentRow.push(currentField);
    if (currentRow.some((f) => f !== "")) {
      rows.push(currentRow);
    }
  }

  return rows;
}
