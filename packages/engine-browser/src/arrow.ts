/**
 * Renderer-side Arrow IPC production.
 *
 * The encoding choice per `ColumnType` comes from `@dashframe/engine`'s
 * type-translation contract, the same table the server's
 * `duckdbColumnsToArrowIpc` encodes from — so the two producers agree by
 * construction rather than by comment.
 */
import {
  ARROW_ENCODING_BY_COLUMN_TYPE,
  type ArrowEncodingName,
  type ColumnType,
} from "@dashframe/engine";
import {
  Bool,
  Float64,
  makeData,
  makeVector,
  Table,
  tableFromIPC,
  tableToIPC,
  TimestampMillisecond,
  Utf8,
  type DataType,
  type Vector,
} from "apache-arrow";

export type ArrowColumn = {
  name: string;
  type: ColumnType;
};

/** Which rows of a column hold a value, one bit each, as Arrow stores them. */
function writeValidity(
  values: readonly unknown[],
  write: (value: NonNullable<unknown>, index: number) => void,
): { nullBitmap: Uint8Array; nullCount: number } {
  const nullBitmap = new Uint8Array((values.length + 7) >> 3);
  let nullCount = 0;
  for (let index = 0; index < values.length; index++) {
    const value = values[index];
    if (value === null || value === undefined) {
      nullCount += 1;
      continue;
    }
    nullBitmap[index >> 3]! |= 1 << (index & 7);
    write(value, index);
  }
  return { nullBitmap, nullCount };
}

/** How many texts are encoded at once; keeps the joined text small. */
const TEXT_BATCH = 16_384;

/**
 * Encodes a text column a batch at a time, because one encoder call per cell
 * is most of the cost of a large import. In plain ASCII every character is one
 * byte, so the text lengths already are the offsets.
 */
function textVector(values: readonly unknown[]): Vector<Utf8> {
  const encoder = new TextEncoder();
  const texts = Array.from({ length: values.length }, () => "");
  const validity = writeValidity(values, (value, index) => {
    texts[index] = String(value);
  });
  const valueOffsets = new Int32Array(values.length + 1);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let start = 0; start < texts.length; start += TEXT_BATCH) {
    const batch = texts.slice(start, start + TEXT_BATCH);
    const joined = batch.join("");
    let bytes = encoder.encode(joined);
    const isAscii = bytes.length === joined.length;
    // Cells are encoded apart, because half an emoji at the end of one cell
    // would join with the half that starts the next.
    if (!isAscii) bytes = new Uint8Array(joined.length * 3);
    let length = 0;
    batch.forEach((text, index) => {
      length += isAscii
        ? text.length
        : encoder.encodeInto(text, bytes.subarray(length)).written;
      valueOffsets[start + index + 1] = size + length;
    });
    size += length;
    chunks.push(isAscii ? bytes : bytes.slice(0, length));
  }
  const data = new Uint8Array(size);
  let position = 0;
  for (const chunk of chunks) {
    data.set(chunk, position);
    position += chunk.length;
  }
  return makeVector(
    makeData({
      type: new Utf8(),
      length: values.length,
      valueOffsets,
      data,
      ...validity,
    }),
  );
}

/** The column builder behind each name the contract encodes to. */
const ARROW_VECTOR_FACTORIES: Record<
  ArrowEncodingName,
  (values: readonly unknown[]) => Vector<DataType>
> = {
  Bool: (values) => {
    const data = new Uint8Array((values.length + 7) >> 3);
    const validity = writeValidity(values, (value, index) => {
      if (value) data[index >> 3]! |= 1 << (index & 7);
    });
    return makeVector(
      makeData({ type: new Bool(), length: values.length, data, ...validity }),
    );
  },
  Float64: (values) => {
    const data = new Float64Array(values.length);
    const validity = writeValidity(values, (value, index) => {
      data[index] = value as number;
    });
    return makeVector(
      makeData({
        type: new Float64(),
        length: values.length,
        data,
        ...validity,
      }),
    );
  },
  TimestampMillisecond: (values) => {
    const data = new BigInt64Array(values.length);
    const validity = writeValidity(values, (value, index) => {
      data[index] = BigInt(Number(value));
    });
    return makeVector(
      makeData({
        type: new TimestampMillisecond(),
        length: values.length,
        data,
        ...validity,
      }),
    );
  },
  Utf8: textVector,
};

/** Encodes a table given as one list of values per column. */
export function createArrowIPCBufferFromColumns(
  columns: (ArrowColumn & { values: readonly unknown[] })[],
): Uint8Array {
  const arrowColumns = Object.fromEntries(
    columns.map(({ name, type, values }) => [
      name,
      ARROW_VECTOR_FACTORIES[ARROW_ENCODING_BY_COLUMN_TYPE[type]](values),
    ]),
  );
  return tableToIPC(new Table(arrowColumns));
}

export function createArrowIPCBufferFromRows(
  rows: Record<string, unknown>[],
  columns: ArrowColumn[],
): Uint8Array {
  return createArrowIPCBufferFromColumns(
    columns.map((column) => ({
      ...column,
      values: rows.map((row) => row[column.name]),
    })),
  );
}

/** Rows read from the start of a table, and again spread over the rest. */
const HEAD_ROWS = 500;
const SPREAD_ROWS = 5_000;

/** Each column's distinct values among a bounded number of its rows. */
export function sampleArrowColumns(ipc: Uint8Array): Record<string, unknown[]> {
  const table = tableFromIPC(ipc);
  const step = Math.max(1, Math.ceil(table.numRows / SPREAD_ROWS));
  return Object.fromEntries(
    table.schema.fields.map((field, index) => {
      const column = table.getChildAt(index);
      const values = new Set<unknown>();
      for (
        let row = 0;
        column && row < table.numRows;
        row += row < HEAD_ROWS ? 1 : step
      ) {
        const value: unknown = column.get(row);
        if (value !== null && value !== undefined) values.add(value);
      }
      return [field.name, [...values]];
    }),
  );
}
