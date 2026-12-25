import type { HostContext } from "./context";
import type { HostMetadata } from "./metadata";

/** Asks a person to classify columns; it never changes what agents may read. */
export async function requestColumnReview(
  ctx: HostContext,
  input: Parameters<HostMetadata["requestColumnReview"]>[0],
) {
  try {
    return await ctx.metadata.requestColumnReview(input);
  } catch (error) {
    // The backend's refusal says which input to fix; the client that carried
    // it only says that the call failed.
    const data = (error as { data?: unknown } | null)?.data;
    throw typeof data === "string" ? new Error(data) : error;
  }
}
