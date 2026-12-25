/**
 * Arrow -> DuckDB ingest: writes record batches into an appender one DuckDB
 * vector (2,048 rows of one column) at a time.
 *
 * The Appender's per-value methods cost a native call or more for every cell,
 * which made the first open of a million-row table take seconds. Arrow and
 * DuckDB lay numbers, validity bits and short text out the same way, so most
 * columns are memory copies; the rest are converted in JS and copied at once.
 *
 * The copies go through `@duckdb/node-bindings`, because node-api only writes
 * vectors value by value. They are unchecked: a byte count must never exceed
 * the vector it is copied to.
 */
import {
  arrowDateToDuckDBDays,
  DEFAULT_DUCKDB_INGEST_TYPE,
  DUCKDB_INGEST_TYPE_BY_ARROW_TYPE,
  type IngestibleArrowTypeName,
} from "@dashframe/engine";
import {
  BIGINT,
  BOOLEAN,
  DATE,
  DOUBLE,
  DuckDBDataChunk,
  TIMESTAMP,
  VARCHAR,
  type DuckDBAppender,
  type DuckDBType,
} from "@duckdb/node-api";
import duckdb, { type Vector as DuckDBVector } from "@duckdb/node-bindings";
import {
  DataType,
  TimeUnit,
  Type as ArrowType,
  type Data,
  type Field,
  type RecordBatch,
} from "apache-arrow";
import { isUtf8 } from "node:buffer";

/** Rows `start` to `start + count` of one Arrow column. */
interface ColumnSlice {
  data: Data;
  /** Reads one row the way apache-arrow presents it; null when unset. */
  read: (row: number) => unknown;
  start: number;
  count: number;
}

type ColumnWriter = (target: DuckDBVector, slice: ColumnSlice) => void;

const VECTOR_ROWS = duckdb.vector_size();

function copyValues(target: DuckDBVector, values: ArrayBufferView): void {
  duckdb.copy_data_to_vector(
    target,
    0,
    // Bindings take an ArrayBuffer; IPC bytes read from disk or HTTP are one.
    toPlainBuffer(values),
    values.byteOffset,
    values.byteLength,
  );
}

function toPlainBuffer({ buffer }: ArrayBufferView): ArrayBuffer {
  if (buffer instanceof ArrayBuffer) return buffer;
  throw new Error("Arrow data must not be in shared memory");
}

/** Converts each value in JS, then copies them to the vector together. */
function converted<T extends number | bigint>(
  allocate: (count: number) => ArrayBufferView & { [index: number]: T },
  convert: (value: unknown) => T,
): ColumnWriter {
  return (target, { read, start, count }) => {
    const values = allocate(count);
    for (let index = 0; index < count; index++) {
      const value = read(start + index);
      if (value !== null && value !== undefined) values[index] = convert(value);
    }
    copyValues(target, values);
  };
}

const writeConvertedDoubles = converted(
  (count) => new Float64Array(count),
  Number,
);

const writeDoubles: ColumnWriter = (target, slice) => {
  const { values } = slice.data;
  if (
    !(values instanceof Float64Array) ||
    values.length < slice.start + slice.count
  )
    return writeConvertedDoubles(target, slice);
  copyValues(target, values.subarray(slice.start, slice.start + slice.count));
};

/** A typed array would wrap a value that does not fit instead of refusing it. */
function toInt64(value: unknown): bigint {
  const integer =
    typeof value === "bigint" ? value : BigInt(Math.trunc(Number(value)));
  if (BigInt.asIntN(64, integer) !== integer)
    throw new Error("bigint out of int64 range");
  return integer;
}

/** The most milliseconds, either side of 1970, that fit in int64 microseconds. */
const MAX_TIMESTAMP_MS = (2n ** 63n - 1n) / 1000n;

const writeConvertedTimestamps = converted(
  (count) => new BigInt64Array(count),
  (value) => toInt64(BigInt(Math.round(Number(value))) * 1000n),
);

/** Milliseconds, the only unit DashFrame itself stores, skip a JS value each. */
const writeTimestamps: ColumnWriter = (target, slice) => {
  const { type, values } = slice.data;
  if (
    !DataType.isTimestamp(type) ||
    type.unit !== TimeUnit.MILLISECOND ||
    !(values instanceof BigInt64Array) ||
    values.length < slice.start + slice.count
  )
    return writeConvertedTimestamps(target, slice);
  const micros = values.slice(slice.start, slice.start + slice.count);
  for (let index = 0; index < micros.length; index++) {
    const millis = micros[index] ?? 0n;
    // Row by row, an unset cell's leftover bytes are skipped and a set one is
    // refused; storing the product here would wrap it to another date.
    if (millis > MAX_TIMESTAMP_MS || millis < -MAX_TIMESTAMP_MS)
      return writeConvertedTimestamps(target, slice);
    micros[index] = millis * 1000n;
  }
  copyValues(target, micros);
};

/** DuckDB's string header: a 4-byte length, then up to 12 bytes of text. */
const STRING_HEADER_BYTES = 16;
const MAX_INLINE_TEXT_BYTES = 12;

/**
 * Whether every cell lies inside `bytes` and is valid UTF-8 by itself. The
 * inline copy below checks neither, and an uploaded file can break both.
 */
function cellsAreWellFormed(
  bytes: Uint8Array,
  offsets: Int32Array,
  { start, count }: ColumnSlice,
): boolean {
  const first = offsets[start];
  if (first === undefined || first < 0) return false;
  let from = first;
  for (let row = start + 1; row <= start + count; row++) {
    const to = offsets[row];
    if (to === undefined || to < from || to > bytes.length) return false;
    // 10xxxxxx continues a character, so a cell starting there splits one.
    if (to > from && ((bytes[from] ?? 0) & 0xc0) === 0x80) return false;
    from = to;
  }
  return isUtf8(bytes.subarray(first, from));
}

/** Encodes text again from JS strings, which replaces invalid characters. */
const writeConvertedText: ColumnWriter = (target, { read, start, count }) => {
  const encoder = new TextEncoder();
  for (let index = 0; index < count; index++) {
    const value = read(start + index);
    if (value !== null && value !== undefined)
      duckdb.vector_assign_string_element_len(
        target,
        index,
        encoder.encode(String(value)),
      );
  }
};

/**
 * Copies Arrow's text bytes without decoding them. Text of up to 12 bytes sits
 * inside DuckDB's string header, so those cells need no native call each.
 */
const writeText: ColumnWriter = (target, slice) => {
  const { valueOffsets: offsets, values: bytes } = slice.data;
  if (
    !(offsets instanceof Int32Array) ||
    !(bytes instanceof Uint8Array) ||
    !cellsAreWellFormed(bytes, offsets, slice)
  )
    return writeConvertedText(target, slice);

  const { start, count } = slice;
  const headers = new Uint8Array(count * STRING_HEADER_BYTES);
  const lengths = new DataView(headers.buffer);
  const long: number[] = [];
  for (let index = 0; index < count; index++) {
    const from = offsets[start + index] ?? 0;
    const length = (offsets[start + index + 1] ?? from) - from;
    if (length > MAX_INLINE_TEXT_BYTES) {
      long.push(index);
      continue;
    }
    const header = index * STRING_HEADER_BYTES;
    lengths.setUint32(header, length, true);
    for (let byte = 0; byte < length; byte++)
      headers[header + 4 + byte] = bytes[from + byte] ?? 0;
  }
  copyValues(target, headers);
  for (const index of long)
    duckdb.vector_assign_string_element_len(
      target,
      index,
      bytes.subarray(offsets[start + index], offsets[start + index + 1]),
    );
};

/**
 * Marks which rows hold a value; both sides keep one bit per row, set if so.
 * A type without its own adapter is read row by row instead: a dictionary or a
 * union can present null for a row its own bitmap calls set.
 */
function writeValidity(
  target: DuckDBVector,
  { data, read, start, count }: ColumnSlice,
  hasOwnAdapter: boolean,
): void {
  if (hasOwnAdapter && data.nullCount === 0) return;
  const firstBit = data.offset + start;
  let bits: Uint8Array;
  if (hasOwnAdapter && data.nullBitmap && firstBit % 8 === 0) {
    bits = data.nullBitmap.subarray(firstBit / 8, (firstBit + count + 7) >> 3);
  } else {
    bits = new Uint8Array((count + 7) >> 3);
    for (let index = 0; index < count; index++) {
      const value = read(start + index);
      if (value !== null && value !== undefined)
        bits[index >> 3] = (bits[index >> 3] ?? 0) | (1 << (index & 7));
    }
  }
  duckdb.vector_ensure_validity_writable(target);
  duckdb.copy_data_to_vector_validity(
    target,
    0,
    toPlainBuffer(bits),
    bits.byteOffset,
    bits.byteLength,
  );
}

type ArrowTypeAdapter = {
  duckdbType: string;
  vectorType: DuckDBType;
  write: ColumnWriter;
};

/**
 * Which DuckDB type an Arrow type becomes is the shared contract's decision
 * (`DUCKDB_INGEST_TYPE_BY_ARROW_TYPE` in `@dashframe/engine`); how its values
 * are written is this module's, because only this side has DuckDB. Pairing
 * them keeps a type from being declared one way and written another. The
 * table fails to compile when the contract names a type it does not list.
 *
 * apache-arrow presents Timestamp and Date as epoch milliseconds and Int64 as
 * bigint. DuckDB stores a TIMESTAMP in microseconds and a DATE in days.
 */
const ARROW_TYPE_ADAPTERS: Record<
  IngestibleArrowTypeName,
  ArrowTypeAdapter & { arrowType: ArrowType }
> = {
  Bool: {
    arrowType: ArrowType.Bool,
    duckdbType: DUCKDB_INGEST_TYPE_BY_ARROW_TYPE.Bool,
    vectorType: BOOLEAN,
    write: converted(
      (count) => new Uint8Array(count),
      (value) => (value ? 1 : 0),
    ),
  },
  Int: {
    arrowType: ArrowType.Int,
    duckdbType: DUCKDB_INGEST_TYPE_BY_ARROW_TYPE.Int,
    vectorType: BIGINT,
    write: converted((count) => new BigInt64Array(count), toInt64),
  },
  Float: {
    arrowType: ArrowType.Float,
    duckdbType: DUCKDB_INGEST_TYPE_BY_ARROW_TYPE.Float,
    vectorType: DOUBLE,
    write: writeDoubles,
  },
  Timestamp: {
    arrowType: ArrowType.Timestamp,
    duckdbType: DUCKDB_INGEST_TYPE_BY_ARROW_TYPE.Timestamp,
    vectorType: TIMESTAMP,
    write: writeTimestamps,
  },
  Date: {
    arrowType: ArrowType.Date,
    duckdbType: DUCKDB_INGEST_TYPE_BY_ARROW_TYPE.Date,
    vectorType: DATE,
    write: converted((count) => new Int32Array(count), arrowDateToDuckDBDays),
  },
  Utf8: {
    arrowType: ArrowType.Utf8,
    duckdbType: DUCKDB_INGEST_TYPE_BY_ARROW_TYPE.Utf8,
    vectorType: VARCHAR,
    write: writeText,
  },
  LargeUtf8: {
    arrowType: ArrowType.LargeUtf8,
    duckdbType: DUCKDB_INGEST_TYPE_BY_ARROW_TYPE.LargeUtf8,
    vectorType: VARCHAR,
    write: writeText,
  },
};

/** Where an Arrow type the contract does not name lands. */
const FALLBACK_ARROW_ADAPTER: ArrowTypeAdapter = {
  duckdbType: DEFAULT_DUCKDB_INGEST_TYPE,
  vectorType: VARCHAR,
  write: writeConvertedText,
};

const ADAPTER_BY_ARROW_TYPE = new Map<number, ArrowTypeAdapter>(
  Object.values(ARROW_TYPE_ADAPTERS).map((adapter) => [
    adapter.arrowType,
    adapter,
  ]),
);

function arrowTypeAdapter(field: Field): ArrowTypeAdapter {
  return ADAPTER_BY_ARROW_TYPE.get(field.type.typeId) ?? FALLBACK_ARROW_ADAPTER;
}

/** The column type a table needs before `appendArrowBatches` can fill it. */
export function arrowFieldToDuckDBType(field: Field): string {
  return arrowTypeAdapter(field).duckdbType;
}

/**
 * Appends record batches, handing the event loop one turn before each vector.
 * A synchronous ingest starves timers and I/O callbacks, so without that turn
 * an abort driven by either could not be seen until the ingest had ended.
 */
export async function appendArrowBatches(
  appender: DuckDBAppender,
  batches: readonly RecordBatch[],
  signal: AbortSignal,
): Promise<void> {
  for (const batch of batches) await appendBatch(appender, batch, signal);
}

async function appendBatch(
  appender: DuckDBAppender,
  batch: RecordBatch,
  signal: AbortSignal,
): Promise<void> {
  const columns = batch.schema.fields.map((field, index) => {
    const vector = batch.getChildAt(index);
    const data = vector?.data[0];
    if (!vector || !data)
      throw new Error(`Arrow column "${field.name}" has no data`);
    return {
      adapter: arrowTypeAdapter(field),
      data,
      read: (row: number): unknown => vector.get(row),
    };
  });
  const chunk = DuckDBDataChunk.create(
    columns.map(({ adapter }) => adapter.vectorType),
  );
  for (let start = 0; start < batch.numRows; start += VECTOR_ROWS) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    signal.throwIfAborted();
    const count = Math.min(VECTOR_ROWS, batch.numRows - start);
    chunk.reset();
    chunk.rowCount = count;
    columns.forEach(({ adapter, data, read }, index) => {
      const target = duckdb.data_chunk_get_vector(chunk.chunk, index);
      const slice = { data, read, start, count };
      adapter.write(target, slice);
      writeValidity(target, slice, adapter !== FALLBACK_ARROW_ADAPTER);
    });
    appender.appendDataChunk(chunk);
  }
}
