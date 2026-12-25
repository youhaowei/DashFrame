/**
 * Local-file ingestion has two memory boundaries: source text parsed in the
 * renderer and encoded Arrow IPC transferred to the server. Arrow string
 * vectors add offsets and validity data, so a file of mostly empty cells can
 * pass the first and exceed the second; the UI states both. A stored table
 * must also fit the host's byte budget for one run (`runBytes`).
 */
export const LOCAL_FILE_SOURCE_LIMIT_MB = 200;
export const LOCAL_ARROW_LIMIT_MB = 250;
export const MAX_LOCAL_ARROW_BYTES = LOCAL_ARROW_LIMIT_MB * 1024 * 1024;
/** A shared host runs queries in a sandbox with far less memory. */
export const HOSTED_FILE_SOURCE_LIMIT_MB = 16;
export const HOSTED_ARROW_LIMIT_MB = 100;
export const MAX_HOSTED_ARROW_BYTES = HOSTED_ARROW_LIMIT_MB * 1024 * 1024;
/** The file types an import accepts, as an `<input accept>` list. */
export const LOCAL_FILE_ACCEPT =
  ".csv,.tsv,.xlsx,.json,text/csv,text/tab-separated-values,application/json";
const helperText = (sourceMB: number, arrowMB: number) =>
  `CSV, TSV, Excel or JSON, up to ${sourceMB}MB per file. ` +
  `Up to ${arrowMB}MB per table once imported.`;
export const LOCAL_FILE_HELPER_TEXT = helperText(
  LOCAL_FILE_SOURCE_LIMIT_MB,
  LOCAL_ARROW_LIMIT_MB,
);
export const HOSTED_FILE_HELPER_TEXT = helperText(
  HOSTED_FILE_SOURCE_LIMIT_MB,
  HOSTED_ARROW_LIMIT_MB,
);

export function localArrowSizeIsAllowed(byteLength: number): boolean {
  return (
    Number.isSafeInteger(byteLength) &&
    byteLength > 0 &&
    byteLength <= MAX_LOCAL_ARROW_BYTES
  );
}
