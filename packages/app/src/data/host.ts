import type {
  HostOperationArgs,
  HostOperationName,
  HostOperationResult,
} from "@dashframe/server/host-contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRuntimeConfig, hostHeaders } from "./runtime";

export class HostOperationError extends Error {
  constructor(
    message: string,
    readonly operationId?: string,
    readonly code?: string,
    /** True when `message` is the server's own error text, not a fallback. */
    readonly serverMessage = false,
  ) {
    super(message);
    this.name = "HostOperationError";
  }
}

/** Shown when DashFrame stops answering mid-request (stopped, crashed, offline). */
export const HOST_INTERRUPTED_MESSAGE =
  "Connection to DashFrame was interrupted. Check that DashFrame is running and try again.";

/** Host resources are HTTP operations; metadata is accessed through Convex. */
export async function requestHost<K extends HostOperationName>(
  operation: K,
  args: HostOperationArgs<K>,
  /** Asked when a queued unsaved result reaches its turn; false skips it. */
  isWanted?: () => boolean,
): Promise<HostOperationResult<K>> {
  const config = getRuntimeConfig();
  if (operation === "runInsight" && config.scheduleInsight)
    return config.scheduleInsight(
      () =>
        // Start the deadline when the tile reaches the front of the queue.
        // The fetch signal also interrupts a stalled response.text() read.
        sendHostRequest(config, operation, args, AbortSignal.timeout(130_000)),
      // A chart presentation is the tile's last call; finishing it paints a
      // tile instead of starting another tile's canonical fetch.
      (args as { presentation?: unknown }).presentation ? "high" : "normal",
    );
  if (operation === "fetchData")
    return previewInTurn(() => {
      if (isWanted?.() === false)
        throw new HostOperationError("The result is no longer needed.");
      return sendHostRequest(
        config,
        operation,
        args,
        AbortSignal.timeout(130_000),
      );
    });
  return sendHostRequest(config, operation, args);
}

let lastPreview: Promise<unknown> = Promise.resolve();

/**
 * Computes unsaved results one at a time. The host runs one and refuses more
 * than a few waiting ones, and a draft's review can ask for dozens at once.
 */
function previewInTurn<T>(run: () => Promise<T>): Promise<T> {
  const result = lastPreview.then(run);
  lastPreview = result.catch(() => {});
  return result;
}

async function sendHostRequest<K extends HostOperationName>(
  config: ReturnType<typeof getRuntimeConfig>,
  operation: K,
  args: HostOperationArgs<K>,
  signal?: AbortSignal,
): Promise<HostOperationResult<K>> {
  let operationId: string | undefined;
  if (operation === "commitBatch") {
    operationId =
      "operationId" in args && typeof args.operationId === "string"
        ? args.operationId
        : crypto.randomUUID();
  }
  const payload = operationId ? { ...args, operationId } : args;
  const { response, body } = await readHostResponse(
    new URL(`/api/host/${operation}`, config.url),
    {
      method: "POST",
      ...requestBody(payload, hostHeaders(config)),
      credentials: "same-origin",
      signal,
    },
    operationId,
    config.onAccessInvalidated,
  );
  if (!response.ok)
    throw responseError(operation, response.status, body, operationId);
  return body as HostOperationResult<K>;
}

/**
 * Arguments travel as JSON. Imported bytes go beside it as a multipart part,
 * because encoding a large table as text costs seconds and several copies.
 */
function requestBody(
  payload: object,
  headers: HeadersInit,
): Pick<RequestInit, "body" | "headers"> {
  if (!("arrow" in payload) || !(payload.arrow instanceof Uint8Array))
    return {
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    };
  const { arrow, ...input } = payload;
  const body = new FormData();
  body.set("input", JSON.stringify(input));
  body.set("arrow", new Blob([arrow as Uint8Array<ArrayBuffer>]));
  // The browser adds the content type itself: it carries the part boundary.
  return { headers, body };
}

async function readHostResponse(
  url: URL,
  init: RequestInit,
  operationId?: string,
  onAccessInvalidated?: (reason: "denied" | "unavailable") => void,
) {
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, init);
    if (response.status === 401 || response.status === 403)
      onAccessInvalidated?.("denied");
    text = await response.text();
  } catch {
    throw interrupted(operationId);
  }
  // DashFrame always answers in JSON; anything else (an empty or cut-off
  // body, a proxy's error page) means the connection dropped mid-request.
  try {
    return { response, body: JSON.parse(text) as unknown };
  } catch {
    throw interrupted(operationId);
  }
}

function interrupted(operationId?: string) {
  if (operationId)
    return new HostOperationError(
      "Host command outcome is unconfirmed; retry with the same operation ID",
      operationId,
      "HOST_BATCH_OUTCOME_UNKNOWN",
    );
  return new HostOperationError(
    HOST_INTERRUPTED_MESSAGE,
    undefined,
    "HOST_UNREACHABLE",
  );
}
function responseError(
  operation: string,
  status: number,
  body: unknown,
  operationId?: string,
) {
  const details = body && typeof body === "object" ? body : {};
  const serverMessage =
    "error" in details && typeof details.error === "string"
      ? details.error
      : undefined;
  return new HostOperationError(
    serverMessage ?? `Host operation ${operation} failed (${status})`,
    "operationId" in details && typeof details.operationId === "string"
      ? details.operationId
      : operationId,
    "code" in details && typeof details.code === "string"
      ? details.code
      : undefined,
    serverMessage !== undefined,
  );
}

export function useHostQuery<K extends HostOperationName>(
  operation: K,
  options?: {
    args?: HostOperationArgs<K>;
    skip?: boolean;
    refetchInterval?: number;
    /** The answer for these args never changes, so never ask twice. */
    immutable?: boolean;
  },
) {
  const args = options?.args ?? ({} as HostOperationArgs<K>);
  return useQuery({
    queryKey: ["host", operation, args],
    queryFn: () => requestHost(operation, args),
    enabled: !options?.skip,
    refetchInterval: options?.refetchInterval,
    ...(options?.immutable ? { staleTime: Infinity } : {}),
  });
}

export function useHostMutation<K extends HostOperationName>(operation: K) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (args: HostOperationArgs<K>) => requestHost(operation, args),
    onSuccess: () => cache.invalidateQueries({ queryKey: ["host"] }),
  });
}
