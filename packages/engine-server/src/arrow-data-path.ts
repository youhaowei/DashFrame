/**
 * Transport: the dedicated Arrow IPC data path.
 *
 * WyStack RPC carries metadata only; Arrow/binary rides this separate HTTP
 * endpoint — the hard boundary from the Data Path & Transport spec (D3). On
 * Electron this is mounted on the same loopback host as the WyStack server but
 * is a distinct route that streams `application/vnd.apache.arrow.stream` bytes,
 * never WyStack frames.
 *
 * Auth reuses the loopback bearer token (the same per-launch token that
 * protects WyStack HTTP/WS — PRs #47/#49). A request with no/invalid token is
 * rejected before any query runs.
 *
 * Every route is addressed by frame id. There is no route that takes raw SQL
 * with no frame, and none that accepts an Arrow upload from a client: remote
 * Arrow upload and client SQL planning are off the active path, so the bytes of
 * a project frame never make a client roundtrip.
 *
 * `POST /frames/:id/tables/:name`
 *   Registers the stored frame `:id` in the engine. The caller sends only
 *   opaque identifiers, never Arrow bytes. `:name` must be the frame's canonical
 *   `frameTableName(id)` — a frame has exactly one name, so any other
 *   identifier is a 400 rather than a second registration of the same frame.
 *
 * `POST /frames/:id/mosaic`
 *   Accepts the Mosaic Coordinator shape `{ type: 'arrow'|'exec'|'json', sql }`
 *   against the frame named in the path, returning Arrow IPC, an empty body, or
 *   JSON rows respectively. Direct native callers may omit `type` and provide
 *   `{ sql, params? }`; typed Mosaic requests reject `params` rather than
 *   silently extending that protocol.
 *
 * This module never inspects or rewrites the SQL it is given. Frames register
 * under the canonical `frameTableName(id)` and client SQL references that name
 * directly — see the route docblock below for why that is not a weakening.
 */
import type { DataFrameStorage, QueryEngine } from "@dashframe/engine";
import { frameTableName } from "@dashframe/engine";
import type { UUID } from "@dashframe/types";
import type { SecretRef, SecretVault } from "@wystack/secret-vault";
import { tableFromIPC } from "apache-arrow";
import { Hono } from "hono";
import { createHash, timingSafeEqual } from "node:crypto";

export const ARROW_STREAM_CONTENT_TYPE = "application/vnd.apache.arrow.stream";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ArrowDataPathOptions {
  /**
   * The engine that executes compiled SQL and registers Arrow tables. Every
   * backing implements the whole `QueryEngine`, so the routes below never have
   * to ask an engine what it can do — there is no half-capable engine to
   * discover at runtime.
   */
  engine: QueryEngine;
  /** Project-owned frames that may be registered without crossing the client. */
  dataFrameStorage?: DataFrameStorage;
  /** Confirms a durable frame is still canonically owned before registration. */
  isFrameAvailable?: (id: UUID) => Promise<boolean>;
  /**
   * Requests that pass the same object wait for one load of a frame instead of
   * each loading it. Defaults to `engine`; a host that wraps one shared engine
   * per request passes the shared engine here.
   */
  loadScope?: object;
  /**
   * Per-launch loopback bearer token (plaintext). When set, every request must
   * carry `Authorization: Bearer <token>`. When unset, the path is open
   * (loopback `dashframe serve` without `--token`) — the same policy as the
   * WyStack server's optional auth.
   *
   * Mutually exclusive with `authRef` + `vault`. Kept for backward compat
   * (existing tests and `dashframe serve`).
   */
  authToken?: string;
  /**
   * Vault-backed auth ref — the vault-stored alternative to `authToken`.
   * When both `authRef` and `vault` are present, token verification resolves
   * the expected value from the vault at each request rather than comparing
   * against a plaintext field. `authToken` is ignored when this pair is set.
   */
  authRef?: SecretRef;
  /**
   * The SecretVault instance paired with `authRef`. Must be provided whenever
   * `authRef` is set.
   */
  vault?: SecretVault;
  /**
   * Authoritative request authentication supplied by the host. When present,
   * this replaces the bearer-token chain below, including tokenless access.
   *
   * This exists for the hosted browser surface, which authenticates with a
   * signed session cookie because it has no channel to receive a bearer token.
   * The host owns that decision; this path only asks.
   *
   * Returning `false` or throwing denies the request. A rejected or revoked
   * identity must never fall through to another credential or tokenless mode.
   * Leaving it unset preserves the standalone token chain.
   */
  authorizeRequest?: (request: Request) => Promise<boolean> | boolean;
}

async function unregisterIfPresent(
  engine: QueryEngine,
  name: string,
): Promise<boolean> {
  try {
    await engine.unregisterTable(name);
    return true;
  } catch {
    return false;
  }
}

async function frameIsUnavailable(
  options: ArrowDataPathOptions,
  id: UUID,
): Promise<boolean> {
  return options.isFrameAvailable
    ? !(await options.isFrameAvailable(id))
    : false;
}

class FrameUnavailableBeforeStreamReadError extends Error {}

async function* availableFrameStream(
  options: ArrowDataPathOptions,
  id: UUID,
  source: AsyncIterable<Uint8Array>,
): AsyncIterable<Uint8Array> {
  if (await frameIsUnavailable(options, id)) {
    throw new FrameUnavailableBeforeStreamReadError();
  }
  yield* source;
}

async function registerStoredFrame(
  options: ArrowDataPathOptions,
  id: UUID,
  name: string,
  checkAvailabilityBeforeRegistration = false,
): Promise<"registered" | "missing" | "unavailable"> {
  const storage = options.dataFrameStorage!;
  if (typeof storage.stream === "function")
    return registerStoredFrameWithoutBatches(
      options,
      id,
      name,
      checkAvailabilityBeforeRegistration,
    );
  if (typeof storage.loadBatches === "function") {
    if (!(await storage.exists(id))) return "missing";
    const batches = storage.loadBatches(id);
    try {
      await options.engine.registerArrowBatches(
        name,
        checkAvailabilityBeforeRegistration
          ? availableFrameStream(options, id, batches)
          : batches,
      );
    } catch (error) {
      if (error instanceof FrameUnavailableBeforeStreamReadError) {
        return "unavailable";
      }
      throw error;
    }
    return "registered";
  }
  return registerStoredFrameWithoutBatches(
    options,
    id,
    name,
    checkAvailabilityBeforeRegistration,
  );
}

async function registerStoredFrameWithoutBatches(
  options: ArrowDataPathOptions,
  id: UUID,
  name: string,
  checkAvailabilityBeforeRegistration: boolean,
): Promise<"registered" | "missing" | "unavailable"> {
  const storage = options.dataFrameStorage!;
  if (typeof storage.stream === "function") {
    if (!(await storage.exists(id))) return "missing";
    const stream = storage.stream(id);
    try {
      await options.engine.registerArrowStream(
        name,
        checkAvailabilityBeforeRegistration
          ? availableFrameStream(options, id, stream)
          : stream,
      );
    } catch (error) {
      if (error instanceof FrameUnavailableBeforeStreamReadError) {
        return "unavailable";
      }
      throw error;
    }
    return "registered";
  }
  const arrow = await storage.load(id);
  if (!arrow) return "missing";
  if (
    checkAvailabilityBeforeRegistration &&
    (await frameIsUnavailable(options, id))
  ) {
    return "unavailable";
  }
  await options.engine.registerArrowTable(name, arrow);
  return "registered";
}

/** Loads in progress, per load scope and table name. They never reject. */
const loadsInProgress = new WeakMap<object, Map<string, Promise<unknown>>>();

/**
 * Load a frame unless the engine already holds it. A frame id always names the
 * same bytes, so a loaded table never goes stale. Charts on one dashboard ask
 * for the same frame at once: later callers wait for the first load, and load
 * the frame themselves only if it failed.
 */
async function ensureFrameLoaded(
  options: ArrowDataPathOptions,
  id: UUID,
  name: string,
): Promise<"registered" | "missing" | "unavailable"> {
  const { engine } = options;
  if (engine.hasTable(name)) return "registered";
  const scope = options.loadScope ?? engine;
  const loads = loadsInProgress.get(scope) ?? new Map();
  loadsInProgress.set(scope, loads);
  const pending = loads.get(name);
  if (pending) {
    await pending;
    if (engine.hasTable(name)) return "registered";
  }
  const load = registerStoredFrame(options, id, name, true);
  const settled = load
    .catch(() => undefined)
    .then(() => {
      if (loads.get(name) === settled) loads.delete(name);
    });
  loads.set(name, settled);
  return load;
}

/**
 * Cleanup can drop a loaded table just before the query reads it. Load the
 * frame again and retry once; any other failure surfaces unchanged.
 */
async function queryLoadedFrame(
  options: ArrowDataPathOptions,
  id: UUID,
  name: string,
  ...query: Parameters<QueryEngine["queryArrow"]>
): Promise<Uint8Array> {
  const { engine } = options;
  try {
    return await engine.queryArrow(...query);
  } catch (error) {
    const signal = query[2];
    if (signal?.aborted || engine.hasTable(name)) throw error;
    if ((await ensureFrameLoaded(options, id, name)) !== "registered")
      throw error;
    return engine.queryArrow(...query);
  }
}

async function frameMissingAfterRegistrationFailure(
  options: ArrowDataPathOptions,
  id: UUID,
  name: string,
): Promise<boolean> {
  if (
    (await options.dataFrameStorage!.exists(id)) &&
    !(await frameIsUnavailable(options, id))
  )
    return false;
  await unregisterIfPresent(options.engine, name);
  return true;
}

async function registrationFailureResponse(
  options: ArrowDataPathOptions,
  id: UUID,
  name: string,
  message: string,
): Promise<Response> {
  if (await frameMissingAfterRegistrationFailure(options, id, name))
    return Response.json({ error: "Frame not found" }, { status: 404 });
  return Response.json({ error: message }, { status: 500 });
}

async function unavailableFrameResponse(
  options: ArrowDataPathOptions,
  id: UUID,
  name: string,
  cleanupError: string,
): Promise<Response | null> {
  if (!(await frameIsUnavailable(options, id))) return null;
  if (!(await unregisterIfPresent(options.engine, name))) {
    return Response.json({ error: cleanupError }, { status: 500 });
  }
  return Response.json(
    { error: "Frame is no longer available" },
    { status: 409 },
  );
}

/** Native shape: `{ sql, params? }` */
interface NativeRequestBody {
  sql?: unknown;
  params?: unknown;
  type?: undefined;
}

/**
 * Mosaic Coordinator shape: `{ type: 'arrow' | 'exec' | 'json', sql: string }`.
 * Cache and priority fields are stripped by the Coordinator before sending.
 */
interface MosaicRequestBody {
  type: "arrow" | "exec" | "json";
  sql?: unknown;
}

type RequestBody = NativeRequestBody | MosaicRequestBody;

function invalidParamsResponse(body: RequestBody): Response | null {
  // Mosaic never sends params. Reject them on typed requests instead of
  // accidentally extending that protocol or forwarding hidden bindings.
  if (body.type !== undefined && "params" in body) {
    return Response.json(
      { error: "params are not supported for typed requests" },
      { status: 400 },
    );
  }

  // Native requests may bind an array of values. A scalar silently coerced to
  // [] would produce a binding-mismatch 500 later, so fail clearly here.
  if (
    "params" in body &&
    body.params !== undefined &&
    !Array.isArray(body.params)
  ) {
    return Response.json({ error: "params must be an array" }, { status: 400 });
  }

  return null;
}

/**
 * Dispatch a parsed Arrow query body to the engine and return an HTTP Response.
 * Extracted to keep the Hono handler below the sonarjs cognitive-complexity cap.
 */
async function dispatchArrowQuery(
  queryArrow: QueryEngine["queryArrow"],
  body: RequestBody,
  signal: AbortSignal,
): Promise<Response> {
  const sql = typeof body.sql === "string" ? body.sql.trim() : "";
  if (!sql) {
    return Response.json(
      { error: "Body must include a non-empty sql string" },
      { status: 400 },
    );
  }

  // Determine query type: Mosaic sends explicit `type`; the native shape has
  // no `type` field and always wants Arrow IPC.
  let queryType: "arrow" | "exec" | "json";
  if (body.type === "exec") {
    queryType = "exec";
  } else if (body.type === "json") {
    queryType = "json";
  } else {
    queryType = "arrow";
  }

  const invalidParams = invalidParamsResponse(body);
  if (invalidParams) return invalidParams;

  if (queryType === "exec") {
    try {
      await queryArrow(sql, [], signal);
    } catch {
      return Response.json(
        { error: "Query execution failed" },
        { status: 500 },
      );
    }
    return new Response(null, { status: 200 });
  }

  let arrow: Uint8Array;
  try {
    arrow = await queryArrow(sql, parseParams(body), signal);
  } catch {
    return Response.json({ error: "Query execution failed" }, { status: 500 });
  }

  if (queryType === "json") {
    try {
      return Response.json(arrowIpcToJsonRows(arrow));
    } catch {
      return Response.json(
        { error: "Result serialization failed" },
        { status: 500 },
      );
    }
  }

  return new Response(arrow, {
    status: 200,
    headers: { "Content-Type": ARROW_STREAM_CONTENT_TYPE },
  });
}

/**
 * Resolve whether the incoming request is authorized.
 *
 * FAIL-CLOSED contract. An auth gate must never wave a request through on an
 * error or misconfiguration — that is the worst failure mode for a security
 * boundary. Every branch that cannot positively confirm the token denies it.
 *
 * Priority:
 *   0. `authorizeRequest` set — the host owns the entire authentication
 *      decision. False or an exception denies, without any fallback.
 *   1. `authRef` set — vault-backed auth is configured. The expected token is
 *      resolved from the vault at call time (no plaintext held in a field). If
 *      `vault` is missing (misconfiguration), or `withSecret` rejects (e.g. a
 *      missing/corrupt keychain blob), the request is DENIED — never allowed.
 *   2. `authToken` set — compare against the plaintext bearer token (legacy /
 *      backward-compat path for tests and `dashframe serve`).
 *   3. Neither — no auth configured; the path is open (loopback dev / serve
 *      without a token). This is the only allow-without-token branch and it is
 *      reached ONLY when the caller configured no auth at all.
 *
 * Returns `true` only when auth passes or no auth is configured; `false` in
 * every other case (wrong token, missing vault, resolution failure).
 */
async function checkAuth(
  request: Request,
  options: ArrowDataPathOptions,
): Promise<boolean> {
  const authHeader = request.headers.get("authorization") ?? undefined;
  if (options.authorizeRequest) {
    try {
      return await options.authorizeRequest(request);
    } catch {
      return false;
    }
  }
  if (options.authRef) {
    // Vault is required whenever authRef is set. createArrowDataPath enforces
    // this at construction, but defend here too: a missing vault means we
    // cannot resolve the expected token, so we must DENY (fail closed), never
    // fall through to the open branch.
    if (!options.vault) return false;
    try {
      return await options.vault.withSecret(options.authRef, async (expected) =>
        tokenOk(authHeader, expected),
      );
    } catch {
      // Resolution failed (missing/corrupt keychain blob, vault error). Auth
      // cannot be confirmed → deny. Surfaces to the caller as 401, not 500.
      return false;
    }
  }
  if (options.authToken) {
    return tokenOk(authHeader, options.authToken);
  }
  return true; // no auth configured — path is open
}

/**
 * Build a Hono router exposing the Arrow data path.
 * Mount it on the loopback host (e.g. under `/data`).
 */
export function createArrowDataPath(options: ArrowDataPathOptions): Hono {
  // Fail-closed invariant: authRef requires vault. Without the vault the ref
  // cannot be resolved and the gate would have no way to validate tokens.
  // Refuse to construct the router rather than silently run an unguarded path.
  if (options.authRef && !options.vault) {
    throw new Error(
      "createArrowDataPath: authRef requires vault — supply a SecretVault " +
        "instance when using vault-backed auth.",
    );
  }

  const app = new Hono();

  // Register a durable project frame directly in native DuckDB. The caller
  // sends only opaque identifiers; Arrow bytes never make a client roundtrip.
  app.post("/frames/:id/tables/:name", async (c) => {
    if (!(await checkAuth(c.req.raw, options))) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const contentType = c.req.header("content-type")?.split(";", 1)[0]?.trim();
    if (contentType?.toLowerCase() !== "application/json") {
      return c.json({ error: "Content-Type must be application/json" }, 415);
    }
    if (!options.dataFrameStorage) {
      return c.json({ error: "Server DataFrame storage is unavailable" }, 503);
    }
    const id = c.req.param("id");
    const name = c.req.param("name");
    if (!UUID_PATTERN.test(id)) {
      return c.json({ error: "Invalid frame id" }, 400);
    }
    // A frame has exactly one name — `frameTableName(id)`. Accepting any other
    // identifier here would reopen what the naming contract closes: an alias
    // that deletion cleanup (which drops only the canonical name) would leave
    // registered, and a way to overwrite another frame's table by registering
    // under its name.
    if (name !== frameTableName(id)) {
      return c.json(
        { error: "Table name must be the frame's canonical table name" },
        400,
      );
    }
    if (await frameIsUnavailable(options, id as UUID)) {
      // Also retries cleanup from an earlier request whose post-registration
      // ownership check lost the race but whose native DROP failed.
      if (!(await unregisterIfPresent(options.engine, name))) {
        return c.json(
          { error: "Frame is unavailable and registration cleanup failed" },
          500,
        );
      }
      return c.json({ error: "Frame is no longer available" }, 404);
    }
    try {
      const registration = await registerStoredFrame(
        options,
        id as UUID,
        name,
        true,
      );
      if (registration !== "registered") {
        return c.json({ error: "Frame not found" }, 404);
      }
    } catch {
      return registrationFailureResponse(
        options,
        id as UUID,
        name,
        "Failed to register frame",
      );
    }
    // Ownership can disappear while native registration is in flight. Undo
    // that late registration before acknowledging it.
    if (await frameIsUnavailable(options, id as UUID)) {
      if (!(await unregisterIfPresent(options.engine, name))) {
        return c.json(
          { error: "Frame was deleted and registration cleanup failed" },
          500,
        );
      }
      return c.json({ error: "Frame is no longer available" }, 409);
    }
    return c.json({ ok: true, id, name });
  });

  // Run a Mosaic query against one stored frame.
  //
  // The frame is named by the path parameter and checked for ownership twice —
  // before registration and after — and the SQL is passed to the engine
  // untouched. That is deliberate, and it is not a weakening: isolation between
  // principals is by ENGINE INSTANCE (one per workspace on the hosted surface),
  // never by reading the statement. The route previously demanded that the SQL
  // mention the double-quoted frame UUID and then substituted the table name
  // into it; a statement naming any other table still ran as written, so the
  // check bought nothing it appeared to buy. Frames now register under the
  // canonical `frameTableName(id)` and the client references that name itself.
  app.post("/frames/:id/mosaic", async (c) => {
    if (!(await checkAuth(c.req.raw, options))) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const contentType = c.req.header("content-type")?.split(";", 1)[0]?.trim();
    if (contentType?.toLowerCase() !== "application/json") {
      return c.json({ error: "Content-Type must be application/json" }, 415);
    }
    if (!options.dataFrameStorage) {
      return c.json({ error: "Server DataFrame storage is unavailable" }, 503);
    }
    const id = c.req.param("id");
    if (
      !UUID_PATTERN.test(id) ||
      (await frameIsUnavailable(options, id as UUID))
    ) {
      return c.json({ error: "Frame not found" }, 404);
    }
    let body: RequestBody;
    try {
      body = (await c.req.json()) as RequestBody;
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    try {
      const registration = await ensureFrameLoaded(
        options,
        id as UUID,
        frameTableName(id),
      );
      if (registration !== "registered") {
        return c.json({ error: "Frame not found" }, 404);
      }
    } catch {
      return registrationFailureResponse(
        options,
        id as UUID,
        frameTableName(id),
        "Failed to register frame",
      );
    }
    // The frame can be deleted while registration is in flight. Match the
    // sibling registration route: remove the late native table before any
    // Mosaic query can run against a no-longer-owned frame.
    const registrationRace = await unavailableFrameResponse(
      options,
      id as UUID,
      frameTableName(id),
      "Frame was deleted and registration cleanup failed",
    );
    if (registrationRace) return registrationRace;
    const response = await dispatchArrowQuery(
      (...query) =>
        queryLoadedFrame(options, id as UUID, frameTableName(id), ...query),
      body,
      c.req.raw.signal,
    );
    // Query execution is another asynchronous boundary. A frame deleted while
    // DuckDB is producing the result must not have its bytes returned after its
    // project ownership has been revoked.
    const queryRace = await unavailableFrameResponse(
      options,
      id as UUID,
      frameTableName(id),
      "Frame was deleted and query cleanup failed",
    );
    if (queryRace) return queryRace;
    return response;
  });

  return app;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseParams(body: RequestBody): readonly unknown[] {
  // Mosaic requests don't carry params (SQL is fully resolved by the time it
  // reaches the connector). A native-shape request may supply them, and they
  // are bound by the engine, never spliced into the SQL text.
  if ("params" in body && Array.isArray(body.params)) {
    return body.params as readonly unknown[];
  }
  return [];
}

/**
 * Decode an Arrow IPC stream buffer into plain JSON rows.
 * Used for Mosaic 'json' query type (column stats, DESCRIBE, etc.).
 */
export function arrowIpcToJsonRows(
  arrow: Uint8Array,
): Record<string, unknown>[] {
  const table = tableFromIPC(arrow);
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < table.numRows; i++) {
    const row: Record<string, unknown> = {};
    for (const field of table.schema.fields) {
      const col = table.getChild(field.name);
      const val = col?.get(i);
      row[field.name] = typeof val === "bigint" ? Number(val) : val;
    }
    rows.push(row);
  }
  return rows;
}

/** Decode and summarize IPC without exposing row values. Throws on bad IPC. */
export function inspectArrowIpc(arrow: Uint8Array): {
  fieldNames: string[];
  rowCount: number;
} {
  const table = tableFromIPC(arrow);
  return {
    fieldNames: table.schema.fields.map((field) => field.name),
    rowCount: table.numRows,
  };
}

function tokenOk(authHeader: string | undefined, expected: string): boolean {
  if (!authHeader?.startsWith("Bearer ")) return false;
  const token = authHeader.slice("Bearer ".length);
  // Hash both sides to fixed-length SHA-256 digests before the constant-time
  // compare, so neither the length nor any prefix of the token leaks via timing.
  // This matches the server's tokenMatches (app.ts) — one comparison discipline
  // across both auth sinks.
  const actualBytes = createHash("sha256").update(token).digest();
  const expectedBytes = createHash("sha256").update(expected).digest();
  return timingSafeEqual(actualBytes, expectedBytes);
}
