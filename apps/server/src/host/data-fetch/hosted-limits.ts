import { MAX_HOSTED_ARROW_BYTES } from "@dashframe/types";
import type { HostContext } from "../context";

const HOSTED_REMOTE_MAX_ROWS = 10_000;
/**
 * JSON text is only a prebuffer proxy for Arrow/in-memory size. Keep a
 * conservative quarter-budget before the shared host reads rows.
 */
export const HOSTED_REMOTE_MAX_BYTES = Math.floor(MAX_HOSTED_ARROW_BYTES / 4);

/** What one remote read may return on a shared host; no limits elsewhere. */
export function hostedReadLimits(ctx: HostContext) {
  return ctx.workspaceOwnerId === undefined
    ? undefined
    : { maxRows: HOSTED_REMOTE_MAX_ROWS, maxBytes: HOSTED_REMOTE_MAX_BYTES };
}
