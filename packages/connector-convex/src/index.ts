import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { checkedAddress } from "@dashframe/connector-rest/src/checked-address";
import { createFieldsFromColumns } from "@dashframe/engine";
import {
  Bool,
  Float64,
  Utf8,
  Table,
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
export type Column = { name: string; type: "number" | "boolean" | "string" };
function isCell(value: unknown): value is Cell {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}
function cellType(value: Cell): Column["type"] {
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  return "string";
}
export function inspectRows(value: unknown) {
  if (!Array.isArray(value)) throw new Error("Expected rows");
  const samples = new Map<string, Cell>();
  for (const row of value) {
    if (!row || Object.getPrototypeOf(row) !== Object.prototype)
      throw new Error("Invalid row");
    for (const [key, v] of Object.entries(row)) {
      if (!key || key === "__proto__" || key.includes("\0") || !isCell(v))
        throw new Error("Expected flat rows");
      if (samples.get(key) == null) samples.set(key, v);
      if (samples.size > 1024 || samples.size * value.length > 1000000)
        throw new Error("Too many cells");
    }
  }
  const columns = Array.from(samples, ([name, sample]) => ({
    name,
    type: cellType(sample),
    sample: sample === null ? null : String(sample).slice(0, 100),
  }));
  const signature = createHash("sha256")
    .update(JSON.stringify([...samples.keys()].sort()))
    .digest("hex");
  return { columns, signature, rows: value as Record<string, Cell>[] };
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
        if (value !== null && typeof value !== type)
          throw new Error("Field type changed");
        return value;
      });
      const types = {
        string: new Utf8(),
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

export async function subscribe(
  config: QueryConfig,
  allowed: ReadonlySet<string>,
  update: (value: unknown) => void,
  failed: () => void,
) {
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
    AbortSignal.timeout(10000),
  );
  // Pin the socket even on SDK reconnects. Preserve the original TLS identity.
  class Socket extends WebSocket {
    constructor(endpoint: string) {
      const target = new URL(endpoint);
      target.hostname = isIP(address) === 6 ? "[" + address + "]" : address;
      super(target, {
        headers: { Host: url.host },
        ...(!isIP(url.hostname.replace(/^\[|\]$/g, ""))
          ? { servername: url.hostname }
          : {}),
        followRedirects: false,
        maxPayload: maxBytes,
      });
      guardMessages(this, failed);
    }
  }
  const client = new ConvexClient(url.origin, {
    webSocketConstructor: Socket as unknown as typeof globalThis.WebSocket,
    skipConvexDeploymentUrlCheck: true,
    logger: false,
    unsavedChangesWarning: false,
  });
  try {
    client.onUpdate(
      makeFunctionReference<"query">(config.path),
      config.args,
      update,
      failed,
    );
    const unsubscribe = client.subscribeToConnectionState((state) => {
      if (
        !state.isWebSocketConnected &&
        (state.hasEverConnected || state.connectionRetries > 0)
      )
        failed();
    });
    return () => {
      unsubscribe();
      return client.close();
    };
  } catch (error) {
    await client.close();
    throw error;
  }
}

// Serialize publications and keep at most one newer full snapshot while busy.
export function watchQuery(
  config: QueryConfig,
  allowed: ReadonlySet<string>,
  publish: (value: unknown) => Promise<void>,
  error: () => Promise<void>,
  connect = subscribe,
) {
  let stopped = false;
  let pending: { value?: unknown } | undefined;
  let running: Promise<void> | undefined;
  let close: (() => Promise<void>) | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;
  function enqueue(next: { value?: unknown }) {
    if (stopped) return;
    pending = next;
    if (!running) running = drain();
  }
  async function drain() {
    while (pending && !stopped) {
      const next = pending;
      pending = undefined;
      try {
        if (!("value" in next)) throw new Error("Disconnected");
        await publish(next.value);
      } catch {
        await error().catch(() => undefined);
      }
    }
    running = undefined;
  }
  async function start() {
    try {
      close = await connect(
        config,
        allowed,
        (value) => {
          delay = 1000;
          enqueue({ value });
        },
        () => enqueue({}),
      );
    } catch {
      enqueue({});
      if (!stopped) {
        retry = setTimeout(() => {
          opening = start();
        }, delay);
        delay = Math.min(delay * 2, 60000);
      }
    }
  }
  let opening = start();
  let closing: Promise<void> | undefined;
  function unsubscribe() {
    stopped = true;
    pending = undefined;
    clearTimeout(retry);
    closing ??= opening.then(() => close?.()).catch(() => undefined);
  }
  return {
    unsubscribe,
    async join() {
      await closing;
      await running;
    },
  };
}
