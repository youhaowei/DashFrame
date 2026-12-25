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

/** A draft's steps in order, or null when it can't answer this call. */
type ReadSteps = (draftId: string) => Promise<readonly unknown[] | null>;

interface SavedCall {
  result: ToolResult;
  draftId?: string;
  /** The draft as the call left it. */
  stepCount: number;
  steps: string;
}

/**
 * What the drafting tools saved lately, so that a call sent again after its
 * answer was lost returns that answer and not a second draft. Only the server
 * can tell: the agent never saw a draft id, and a proposal generates new
 * artifact ids each time it runs.
 *
 * An earlier answer stands only while the draft still begins with the steps the
 * call left there. Whoever removes or replaces one, the call is new again.
 *
 * Shared by every session of a route, because a dropped connection usually
 * comes back as a new session. Kept in memory: after a restart, a repeated call
 * is a new one again.
 */
export class RecentProposals {
  private readonly calls = new Map<
    string,
    { at: number; saved: Promise<SavedCall> }
  >();

  constructor(private readonly now: () => number = Date.now) {}

  async run(
    call: { principal: unknown; tool: string; args: unknown },
    readSteps: ReadSteps,
    save: () => Promise<ToolResult>,
  ): Promise<ToolResult> {
    for (const [key, { at }] of this.calls)
      if (this.now() - at > REMEMBERED_MS) this.calls.delete(key);
    const key = JSON.stringify(call, sortedKeys);
    const earlier = this.calls.get(key);
    if (earlier) {
      // It may still be running: a client can stop waiting before the host does.
      // If it fails, its own caller gets the error and this call saves instead:
      // the dropped connection may be what stopped it.
      const [outcome] = await Promise.allSettled([earlier.saved]);
      if (
        outcome.status === "fulfilled" &&
        outcome.value.draftId !== undefined
      ) {
        const { result, draftId, stepCount, steps } = outcome.value;
        const now = await readSteps(draftId);
        if (
          now &&
          JSON.stringify(now.slice(0, stepCount), sortedKeys) === steps
        )
          return repeated(result, draftId);
      }
      // Unless another repeat got here first and is saving it anew.
      if (this.calls.get(key) !== earlier)
        return this.run(call, readSteps, save);
    }
    const entry = { at: this.now(), saved: saveAndRead(save, readSteps) };
    this.calls.set(key, entry);
    const forget = () => {
      if (this.calls.get(key) === entry) this.calls.delete(key);
    };
    try {
      const { result, draftId } = await entry.saved;
      if (draftId === undefined) forget();
      return result;
    } catch (error) {
      forget();
      throw error;
    }
  }
}

async function saveAndRead(
  save: () => Promise<ToolResult>,
  readSteps: ReadSteps,
): Promise<SavedCall> {
  const result = await save();
  const draftId = draftIdOf(result);
  let steps: readonly unknown[] | null = null;
  try {
    if (draftId !== undefined) steps = await readSteps(draftId);
  } catch (error) {
    // The proposal is saved all the same; only a repeat won't be recognized.
    console.warn("[dashframe] could not read back a saved proposal", error);
  }
  return {
    result,
    ...(steps ? { draftId } : {}),
    stepCount: steps?.length ?? 0,
    steps: JSON.stringify(steps, sortedKeys),
  };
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
