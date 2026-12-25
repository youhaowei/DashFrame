import { setTimeout as sleep } from "node:timers/promises";
import { Type, validateToolArgs } from "@dashframe/assistant";
import { followPages } from "@dashframe/convex-backend/pages";
import { getFieldSensitivity } from "@dashframe/types";
import { z } from "zod";
import type { ApplicationOperations } from "../host/application";
import type { McpRequestContext } from "./route";
import type { McpTool } from "./tools";

/** Clients commonly give up on a tool call after a minute. */
const MAX_WAIT_SECONDS = 50;
const DEFAULT_WAIT_SECONDS = 45;
const POLL_MS = 2_000;

/** The parts of each host answer this tool reads. */
const tablePage = z.object({
  page: z.array(
    z.object({
      id: z.string(),
      fields: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          sensitivity: z
            .enum(["unclassified", "sensitive", "cleared"])
            .optional(),
        }),
      ),
    }),
  ),
  isDone: z.boolean(),
  continueCursor: z.string(),
  splitCursor: z.string().nullish(),
  pageStatus: z.enum(["SplitRecommended", "SplitRequired"]).nullish(),
});
const draftList = z.array(
  z.object({ draftId: z.string(), openFeedbackCount: z.number() }),
);
const draftDetail = z.object({
  feedback: z.array(
    z.object({
      feedbackId: z.string(),
      message: z.string(),
      reply: z.string().nullable(),
    }),
  ),
});
const waitInput = z.object({
  draftId: z.string().optional(),
  columns: z
    .object({ tableId: z.string(), fieldIds: z.array(z.string()) })
    .optional(),
  seconds: z.number().default(DEFAULT_WAIT_SECONDS),
});

type Answer = Record<string, unknown> & { text: string };

/**
 * Lets an agent stay in the conversation while a person decides something in
 * DashFrame, so nobody has to go back and tell it to continue. It only watches:
 * it can neither answer for the person nor see more than the other read tools.
 */
export function createWaitTool(
  app: ApplicationOperations,
  context: McpRequestContext,
): McpTool {
  const closed = { additionalProperties: false };
  const principal = { principal: context.principal };
  const inputSchema = Type.Object(
    {
      draftId: Type.Optional(
        Type.String({
          format: "uuid",
          description: "A draft you gave the person to review.",
        }),
      ),
      columns: Type.Optional(
        Type.Object(
          {
            tableId: Type.String({ minLength: 1 }),
            fieldIds: Type.Array(Type.String({ minLength: 1 }), {
              minItems: 1,
              maxItems: 100,
            }),
          },
          {
            ...closed,
            description: "Columns you asked for with request_column_review.",
          },
        ),
      ),
      seconds: Type.Optional(
        Type.Integer({
          minimum: 1,
          maximum: MAX_WAIT_SECONDS,
          default: DEFAULT_WAIT_SECONDS,
        }),
      ),
    },
    closed,
  );

  async function columnAnswer(asked: {
    tableId: string;
    fieldIds: string[];
  }): Promise<Answer | null> {
    const tables = await followPages(async (paginationOpts) =>
      tablePage.parse(
        await app.execute("listDataTables", { paginationOpts }, principal),
      ),
    );
    const table = tables.find(({ id }) => id === asked.tableId);
    if (!table) throw new Error("Data table not found.");
    const columns = asked.fieldIds.map((id) => {
      const field = table.fields.find((candidate) => candidate.id === id);
      if (!field) throw new Error(`No column ${id} in this data table.`);
      return { id, name: field.name, sensitivity: getFieldSensitivity(field) };
    });
    if (columns.some(({ sensitivity }) => sensitivity === "unclassified"))
      return null;
    const names = (mark: string) =>
      columns
        .filter(({ sensitivity }) => sensitivity === mark)
        .map(({ name }) => name)
        .join(", ") || "none";
    return {
      status: "columns_answered",
      columns,
      text: `The person decided. You may read: ${names("cleared")}. Kept hidden: ${names("sensitive")}. Go on with the task.`,
    };
  }

  async function draftAnswer(draftId: string): Promise<Answer | null> {
    const drafts = draftList.parse(
      await app.execute("listDrafts", {}, principal),
    );
    const draft = drafts.find((candidate) => candidate.draftId === draftId);
    if (!draft)
      return {
        status: "draft_closed",
        text: "This draft is no longer open: the person published or discarded it. To see which, read it without a draftId and compare it with what you proposed: something new is missing and an edit is undone if they discarded it.",
      };
    if (!draft.openFeedbackCount) return null;
    const { feedback } = draftDetail.parse(
      await app.execute("getDraft", { draftId }, principal),
    );
    const open = feedback.filter(({ reply }) => reply === null);
    if (!open.length) return null;
    const comments = open.map(
      ({ feedbackId, message }) => `- [${feedbackId}] ${message}`,
    );
    return {
      status: "draft_sent_back",
      feedback: open.map(({ feedbackId, message }) => ({
        feedbackId,
        message,
      })),
      text: `The person sent the draft back. Read it with read_draft, fix it with revise_draft, and answer each comment there:\n${comments.join("\n")}`,
    };
  }

  return {
    name: "wait_for_person",
    title: "Wait for the person",
    description:
      "Wait until the person answers in DashFrame, so you can carry on without them coming back to tell you. Call it after request_column_review (give columns), or after handing over a draft (give draftId); with both, the first answer ends the wait. First tell the person what you need and where. It returns as soon as they mark the columns, send the draft back, or publish or discard it. still_waiting means nothing happened yet: call it again, and stop after a few minutes and say what you are waiting for.",
    inputSchema,
    outputSchema: Type.Object(
      {
        status: Type.Union(
          [
            "columns_answered",
            "draft_sent_back",
            "draft_closed",
            "still_waiting",
          ].map((value) => Type.Literal(value)),
        ),
        columns: Type.Optional(
          Type.Array(
            Type.Object(
              {
                id: Type.String(),
                name: Type.String(),
                sensitivity: Type.String(),
              },
              closed,
            ),
          ),
        ),
        feedback: Type.Optional(
          Type.Array(
            Type.Object(
              { feedbackId: Type.String(), message: Type.String() },
              closed,
            ),
          ),
        ),
      },
      closed,
    ),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async execute(args, signal) {
      const checked = validateToolArgs(inputSchema, args);
      if (!checked.ok) throw new Error(checked.error.message);
      const { draftId, columns, seconds } = waitInput.parse(checked.value);
      if (!draftId && !columns)
        throw new Error("Give the draftId or the columns you wait for.");
      const until = Date.now() + seconds * 1_000;
      let answer: Answer | null = null;
      for (;;) {
        if (columns) answer = await columnAnswer(columns);
        if (!answer && draftId) answer = await draftAnswer(draftId);
        const left = until - Date.now();
        if (answer || left <= 0) break;
        await sleep(Math.min(POLL_MS, left), undefined, { signal });
      }
      const { text, ...result } = answer ?? {
        status: "still_waiting",
        text: "The person has not answered yet. Call wait_for_person again to keep waiting.",
      };
      return {
        content: [{ type: "text", text }],
        structuredContent: result,
      };
    },
  };
}
