import { ConvexError, v } from "convex/values";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";

/** One line on a tab and one sentence on the review page. */
const INTENT_LIMIT = 300;
const TEXT_LIMIT = 2000;
/** Comments one draft may hold; past it the draft is better discarded. */
const FEEDBACK_LIMIT = 50;

/** What the draft is for, in its author's words, on one line. */
export function draftIntent(value: string): string {
  const intent = value.replaceAll(/\s+/g, " ").trim();
  if (!intent) throw new ConvexError("Draft intent must not be empty");
  if (intent.length > INTENT_LIMIT)
    throw new ConvexError(
      `Draft intent is limited to ${INTENT_LIMIT} characters`,
    );
  return intent;
}

function feedbackText(value: string, label: string): string {
  const text = value.trim();
  if (!text) throw new ConvexError(`${label} must not be empty`);
  if (text.length > TEXT_LIMIT)
    throw new ConvexError(`${label} is limited to ${TEXT_LIMIT} characters`);
  return text;
}

export const feedbackEntry = v.object({
  feedbackId: v.string(),
  message: v.string(),
  createdAt: v.string(),
  /** What the draft's author did about it; null while it waits for them. */
  reply: v.union(v.string(), v.null()),
  repliedAt: v.union(v.string(), v.null()),
});

async function feedbackRows(ctx: QueryCtx, draft: Doc<"drafts">) {
  return ctx.db
    .query("draftFeedback")
    .withIndex("by_workspaceId_and_draftId", (q) =>
      q.eq("workspaceId", draft.workspaceId).eq("draftId", draft.draftId),
    )
    .take(FEEDBACK_LIMIT);
}

/** Every comment on a draft, oldest first. */
export async function draftFeedback(
  ctx: QueryCtx,
  draft: Doc<"drafts">,
): Promise<(typeof feedbackEntry.type)[]> {
  return (await feedbackRows(ctx, draft)).map((row) => ({
    feedbackId: row.feedbackId,
    message: row.message,
    createdAt: new Date(row.createdAt).toISOString(),
    reply: row.reply?.text ?? null,
    repliedAt: row.reply ? new Date(row.reply.createdAt).toISOString() : null,
  }));
}

export async function addFeedback(
  ctx: MutationCtx,
  draft: Doc<"drafts">,
  author: string,
  message: string,
) {
  const text = feedbackText(message, "Feedback");
  if ((await feedbackRows(ctx, draft)).length >= FEEDBACK_LIMIT)
    throw new ConvexError(`A draft holds at most ${FEEDBACK_LIMIT} comments`);
  const feedbackId = crypto.randomUUID();
  await ctx.db.insert("draftFeedback", {
    workspaceId: draft.workspaceId,
    draftId: draft.draftId,
    feedbackId,
    author,
    message: text,
    createdAt: Date.now(),
  });
  return feedbackId;
}

/** Answer comments by id, so one written meanwhile stays open. */
export async function replyToFeedback(
  ctx: MutationCtx,
  draft: Doc<"drafts">,
  replies: { feedbackId: string; reply: string }[],
) {
  if (!replies.length) return;
  const rows = new Map(
    (await feedbackRows(ctx, draft)).map((row) => [row.feedbackId, row]),
  );
  for (const { feedbackId, reply } of replies) {
    const row = rows.get(feedbackId);
    if (!row) throw new ConvexError(`Feedback ${feedbackId} not found`);
    await ctx.db.patch(row._id, {
      reply: { text: feedbackText(reply, "Reply"), createdAt: Date.now() },
    });
  }
}

export async function eraseFeedback(ctx: MutationCtx, draft: Doc<"drafts">) {
  for (const row of await feedbackRows(ctx, draft))
    await ctx.db.delete(row._id);
}
