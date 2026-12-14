import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { checkedAddress } from "@dashframe/connector-rest/src/checked-address";
import { createFieldsFromColumns, isDateString } from "@dashframe/engine";
import {
  Bool,
  Float64,
  Utf8,
  Table,
  TimestampMillisecond,
  tableToIPC,
  vectorFromArray,
} from "apache-arrow";
import { ConvexClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import WebSocket from "ws";
import { guardMessages, maxBytes } from "./transport.js";

export type QueryConfig = {
  url: string;
  path: string;
  args: Record<string, unknown>;
};
type Cell = string | number | boolean | null;
export type Column = {
  name: string;
  type: "number" | "boolean" | "string" | "date";
};
function isCell(value: unknown): value is Cell {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}
function cellType(
  value: Cell,
  name: string,
  rows: Record<string, unknown>[],
): Column["type"] {
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (
    typeof value === "string" &&
    rows.every((row) => {
      const cell = Object.hasOwn(row, name) ? row[name] : null;
      return cell === null || (typeof cell === "string" && isDateString(cell));
    })
  )
    return "date";
  return "string";
}
function validateFieldName(key: string) {
  if (!key || key === "__proto__" || key.includes("\0"))
    throw new Error("Invalid field name");
}
export function inspectRows(value: unknown) {
  if (!Array.isArray(value)) throw new Error("Expected rows");
  const samples = new Map<string, Cell | undefined>();
  for (const row of value) {
    if (!row || Object.getPrototypeOf(row) !== Object.prototype)
      throw new Error("Invalid row");
    for (const [key, v] of Object.entries(row)) {
      validateFieldName(key);
      // Unsupported fields cannot be offered for import. Keep counting their
      // names for the size limits, even when the first value is unsupported.
      if (!isCell(v)) samples.set(key, undefined);
      else if (!samples.has(key) || samples.get(key) === null)
        samples.set(key, v);
      if (samples.size > 1024 || samples.size * value.length > 1000000)
        throw new Error("Too many cells");
    }
  }
  const supported = Array.from(samples).filter(
    (entry): entry is [string, Cell] => entry[1] !== undefined,
  );
  const columns = Array.from(supported, ([name, sample]) => ({
    name,
    type: cellType(sample, name, value),
    sample: sample === null ? null : String(sample).slice(0, 100),
  }));
  const signature = createHash("sha256")
    .update(JSON.stringify(columns.map((c) => c.name).sort()))
    .digest("hex");
  return { columns, signature, rows: value as Record<string, unknown>[] };
}
export function project(
  snapshot: ReturnType<typeof inspectRows>,
  columns: Column[],
  tableId: string,
) {
  const vectors = Object.fromEntries(
    columns.map(({ name, type }) => {
      const values = snapshot.rows.map((row) => {
        const value = Object.hasOwn(row, name) ? row[name] : null;
        if (type === "date" && value !== null) {
          if (typeof value !== "string" || !isDateString(value))
            throw new Error("Invalid date");
          return Date.parse(value.trim());
        }
        if (!isCell(value) || (value !== null && typeof value !== type))
          throw new Error("Field type changed");
        return value;
      });
      const types = {
        string: new Utf8(),
        date: new TimestampMillisecond(),
        boolean: new Bool(),
        number: new Float64(),
      };
      return [name, vectorFromArray(values, types[type])];
    }),
  );
  return {
    arrowBuffer: tableToIPC(new Table(vectors)),
    fields: createFieldsFromColumns(columns, tableId),
    rowCount: snapshot.rows.length,
  };
}

const handshakeTimeout = 10000;
const firstResultTimeout = 15000;

// Exactly one SDK client per attempt. Its lifetime ends at disconnect, error,
// first-result timeout or cancellation. Only the source supervisor retries.
export async function runQuery(
  config: QueryConfig,
  allowed: ReadonlySet<string>,
  signal: AbortSignal,
  receive: (value: unknown) => void,
): Promise<void> {
  const url = new URL(config.url);
  if (
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !/^([\w-]+\/)*[\w-]+:[\w-]+$/.test(config.path)
  )
    throw new Error("Invalid query");
  const address = await checkedAddress(
    url,
    allowed,
    AbortSignal.any([signal, AbortSignal.timeout(handshakeTimeout)]),
  );
  signal.throwIfAborted();
  const attempt: { socket?: Socket } = {};
  let client: ConvexClient | undefined;
  let finish!: () => void;
  let fail!: (error?: Error) => void;
  const done = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = (error) => reject(error ?? new Error("Convex disconnected"));
  });
  const timer = setTimeout(
    () => fail(new Error("Convex query timed out")),
    firstResultTimeout,
  );
  function abort() {
    // SDK close in CONNECTING waits for a peer event. Disarm SDK retries and
    // explicitly destroy the transport, without joining that promise.
    finish();
    if (!client) return;
    client.close().catch(() => undefined);
    client = undefined;
    attempt.socket?.destroyAttempt();
  }
  class Socket extends WebSocket {
    private handshake?: ReturnType<typeof setTimeout>;

    constructor(endpoint: string) {
      // A scheduled SDK reconnect must never acquire a second physical socket.
      if (attempt.socket) {
        fail();
        return attempt.socket;
      }
      const target = new URL(endpoint);
      target.hostname = isIP(address) === 6 ? "[" + address + "]" : address;
      super(target, {
        headers: { Host: url.host },
        ...(!isIP(url.hostname.replace(/^\[|\]$/g, ""))
          ? { servername: url.hostname }
          : {}),
        followRedirects: false,
        maxPayload: maxBytes,
        handshakeTimeout,
      });
      // Bun's ws implementation may ignore handshakeTimeout.
      attempt.socket = this;
      this.handshake = setTimeout(
        () => fail(new Error("Convex handshake timed out")),
        handshakeTimeout,
      );
      this.addEventListener("open", () => clearTimeout(this.handshake));
      guardMessages(this, () => fail());
      this.addEventListener("close", () => fail());
    }

    override close(code?: number, reason?: string | Buffer) {
      // Convex schedules its own retry immediately after calling close(),
      // without waiting for the peer. Finish before that timer can fire.
      fail();
      super.close(code, reason);
    }

    destroyAttempt() {
      clearTimeout(this.handshake);
      this.terminate();
    }
  }
  signal.addEventListener("abort", abort, { once: true });
  try {
    client = new ConvexClient(url.origin, {
      webSocketConstructor: Socket as unknown as typeof globalThis.WebSocket,
      skipConvexDeploymentUrlCheck: true,
      logger: false,
      unsavedChangesWarning: false,
    });
    client.onUpdate(
      makeFunctionReference<"query">(config.path),
      config.args,
      (value) => {
        if (signal.aborted) return;
        clearTimeout(timer);
        receive(value);
      },
      fail,
    );
    await done;
  } finally {
    signal.removeEventListener("abort", abort);
    clearTimeout(timer);
    abort();
  }
}

// Unsaved queries use the same cancellable attempt as persisted sources.
export async function firstResult(
  config: QueryConfig,
  allowed: ReadonlySet<string>,
  signal: AbortSignal,
) {
  const one = new AbortController();
  let result: unknown;
  await runQuery(
    config,
    allowed,
    AbortSignal.any([signal, one.signal]),
    (value) => {
      result = value;
      one.abort();
    },
  );
  signal.throwIfAborted();
  return inspectRows(result);
}
