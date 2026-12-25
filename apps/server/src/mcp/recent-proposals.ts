import type { McpTool } from "./tools";

type ToolResult = Awaited<ReturnType<McpTool["execute"]>>;

/** An agent sends a lost call again within minutes; later it means a new one. */
const REMEMBERED_MS = 10 * 60_000;

/** Same request, same text, whatever order a client writes the keys in. */
function sortedKeys(_key: string, value: unknown): unknown {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
      )
    : value;
}

function draftIdOf(result: ToolResult): string | undefined {
  const draftId = result.structuredContent?.draftId;
  return typeof draftId === "string" ? draftId : undefined;
}

/**
 * What the drafting tools saved lately, so that a call sent again after its
 * answer was lost returns that answer and not a second draft. Only the server
 * can tell: the agent never saw a draft id, and a proposal generates new
 * artifact ids each time it runs.
 *
 * Shared by every session of a route, because a dropped connection usually
 * comes back as a new session. Kept in memory: after a restart, a repeated call
 * is a new one again.
 */
export class RecentProposals {
  private readonly calls = new Map<
    string,
    { at: number; result: Promise<ToolResult> }
  >();

  constructor(private readonly now: () => number = Date.now) {}

  /** `isOpen` says whether a person still has the draft to review. */
  async run(
    call: { principal: unknown; tool: string; args: unknown },
    isOpen: (draftId: string) => Promise<boolean>,
    save: () => Promise<ToolResult>,
  ): Promise<ToolResult> {
    for (const [key, { at }] of this.calls)
      if (this.now() - at > REMEMBERED_MS) this.calls.delete(key);
    const key = JSON.stringify(call, sortedKeys);
    const earlier = this.calls.get(key);
    if (earlier) {
      // It may still be running: a client can stop waiting before the host does.
      const result = await earlier.result;
      const draftId = draftIdOf(result);
      if (draftId !== undefined && (await isOpen(draftId)))
        return repeated(result, draftId);
      // Unless another repeat got here first and is saving it anew.
      if (this.calls.get(key) !== earlier) return this.run(call, isOpen, save);
    }
    const result = save();
    this.calls.set(key, { at: this.now(), result });
    try {
      return await result;
    } catch (error) {
      if (this.calls.get(key)?.result === result) this.calls.delete(key);
      throw error;
    }
  }

  /** After a revision, the draft may no longer hold what a call added. */
  async forget(draftId: string): Promise<void> {
    for (const [key, { result }] of this.calls) {
      const saved = await result.then(draftIdOf, () => undefined);
      if (saved === draftId) this.calls.delete(key);
    }
  }
}

function repeated(result: ToolResult, draftId: string): ToolResult {
  const note =
    `Draft ${draftId} already has this from the same call moments ago, so ` +
    "nothing was added. To add a second copy, change its name or text.";
  const { structuredContent } = result;
  const warnings = structuredContent?.warnings;
  return {
    ...result,
    content: [...result.content, { type: "text", text: note }],
    // Every propose tool can return warnings; draft_batch has only its text.
    ...(structuredContent?.status === "draft"
      ? {
          structuredContent: {
            ...structuredContent,
            warnings: [...(Array.isArray(warnings) ? warnings : []), note],
          },
        }
      : {}),
  };
}
