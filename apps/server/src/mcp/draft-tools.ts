import { Type, validateToolArgs, type TSchema } from "@dashframe/assistant";
import { COMMAND_PATHS } from "@dashframe/types";
import { ConvexError } from "convex/values";
import type { ApplicationOperations } from "../host/application";
import type { McpRequestContext } from "./route";
import type { McpTool } from "./tools";

const CLOSED_SCHEMA = { additionalProperties: false } as const;

export const draftIntentSchema = Type.String({
  minLength: 1,
  maxLength: 300,
  description:
    "What the whole draft is for, in one plain sentence to the person who " +
    'reviews it, such as "Compare revenue by channel instead of by product, ' +
    'as you asked". Set it when you open a draft; a later value replaces it.',
});

const draftIdSchema = Type.String({ format: "uuid" });
const nullableString = Type.Union([Type.String(), Type.Null()]);

const feedbackSchema = Type.Array(
  Type.Object(
    {
      feedbackId: Type.String(),
      message: Type.String(),
      createdAt: Type.String(),
      reply: nullableString,
      repliedAt: nullableString,
    },
    CLOSED_SCHEMA,
  ),
);

export interface DraftListing {
  draftId: string;
  intent: string | null;
  title: string | null;
  commandCount: number;
  openFeedbackCount: number;
  createdAt: string;
  updatedAt: string | null;
  createdBy: "user" | "service" | "host";
}

export interface DraftDetail {
  draftId: string;
  intent: string | null;
  logSignature: string;
  steps: { path: string; summary: string; args: Record<string, unknown> }[];
  feedback: {
    feedbackId: string;
    message: string;
    createdAt: string;
    reply: string | null;
    repliedAt: string | null;
  }[];
}

/** One revision, as the host takes it. */
export interface DraftRevision {
  draftId: string;
  expectedLogSignature: string;
  removals: number[];
  replaceSteps: { step: number; type: string; args: Record<string, unknown> }[];
  commands: { type: string; args: Record<string, unknown> }[];
  intent?: string;
  replies: { feedbackId: string; reply: string }[];
}

const commandNames = new Map<string, string>(
  Object.entries(COMMAND_PATHS).map(([name, path]) => [path, name]),
);

/** The name agents use for a command, from the path the backend stores. */
export function commandNameOf(path: string): string {
  return commandNames.get(path) ?? path;
}

/** Where a person reviews a draft, when the host has a web address. */
export const reviewUrlSchema = Type.Optional(
  Type.String({
    description: "Give this to the person who will review the draft.",
  }),
);

export function reviewLink(context: McpRequestContext, draftId: string) {
  return context.appOrigin === undefined
    ? {}
    : { reviewUrl: `${context.appOrigin}/drafts/${draftId}` };
}

function checkedArgs(schema: TSchema, args: unknown): Record<string, unknown> {
  const checked = validateToolArgs(schema, args);
  if (!checked.ok) throw new Error(checked.error.message);
  return checked.value as Record<string, unknown>;
}

/**
 * What the backend said, in its own words. Over HTTP a deliberate refusal
 * carries its text in `data`; `message` is only a generic server error.
 */
function backendError(error: unknown): Error {
  if (error instanceof ConvexError && typeof error.data === "string")
    return new Error(error.data, { cause: error });
  return error instanceof Error ? error : new Error(String(error));
}

/** What a draft would do, step by step, without how the review words it. */
export async function draftSteps(
  app: ApplicationOperations,
  principal: unknown,
  draftId: string,
): Promise<readonly unknown[]> {
  const detail = await app.execute("getDraft", { draftId }, { principal });
  if (typeof detail !== "object" || !detail || !("steps" in detail)) return [];
  return Array.isArray(detail.steps)
    ? detail.steps.map(({ path, args }) => ({ path, args }))
    : [];
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * The tools that let an agent come back to a draft: find the ones a person
 * sent back, read what they wrote, and fix that same draft. None of them can
 * publish, and none can write a comment as the person.
 */
export function createDraftReviewTools(options: {
  app: ApplicationOperations;
  context: McpRequestContext;
  names: { list: string; read: string; revise: string; batch: string };
  commandSchema: TSchema;
  chartsSchema: TSchema;
  revise(revision: DraftRevision): Promise<{
    draftId: string;
    commandCount: number;
    logSignature: string;
    charts: unknown[];
    notes: string[];
  }>;
}): McpTool[] {
  const { app, context, names } = options;
  const readOnly = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };

  const listInput = Type.Object({}, CLOSED_SCHEMA);
  const listTool: McpTool = {
    name: names.list,
    description: [
      "List your drafts that a person has not published or discarded yet.",
      "openFeedbackCount above zero means a person sent the draft back: read",
      `their comments with ${names.read}, then fix the same draft with`,
      `${names.revise} instead of opening a new one. Check this when you start`,
      "work and whenever the person says they left feedback.",
    ].join("\n"),
    inputSchema: listInput,
    outputSchema: Type.Object(
      {
        drafts: Type.Array(
          Type.Object(
            {
              draftId: Type.String(),
              intent: nullableString,
              title: nullableString,
              stepCount: Type.Integer({ minimum: 0 }),
              openFeedbackCount: Type.Integer({ minimum: 0 }),
              createdAt: Type.String(),
              updatedAt: nullableString,
              reviewUrl: reviewUrlSchema,
            },
            CLOSED_SCHEMA,
          ),
        ),
      },
      CLOSED_SCHEMA,
    ),
    annotations: readOnly,
    async execute(args) {
      checkedArgs(listInput, args);
      const listed = (await app.execute(
        "listDrafts",
        {},
        { principal: context.principal },
      )) as DraftListing[];
      // A user principal also sees drafts that access keys own, but only
      // their owner may revise them.
      const isService =
        (context.principal as { kind?: string }).kind === "service";
      const drafts = listed
        .filter((draft) => isService || draft.createdBy !== "service")
        .map((draft) => ({
          draftId: draft.draftId,
          intent: draft.intent,
          title: draft.title,
          stepCount: draft.commandCount,
          openFeedbackCount: draft.openFeedbackCount,
          createdAt: draft.createdAt,
          updatedAt: draft.updatedAt,
          ...reviewLink(context, draft.draftId),
        }));
      const lines = drafts.map(
        (draft) =>
          `${draft.draftId}: ${draft.title ?? "Empty draft"} ` +
          `(${plural(draft.stepCount, "step")}, ` +
          `${plural(draft.openFeedbackCount, "open comment")})`,
      );
      return {
        content: [
          {
            type: "text",
            text: lines.length ? lines.join("\n") : "No drafts are waiting.",
          },
        ],
        structuredContent: { drafts },
      };
    },
  };

  const readInput = Type.Object({ draftId: draftIdSchema }, CLOSED_SCHEMA);
  const readTool: McpTool = {
    name: names.read,
    description: [
      "Read one draft: its intent, every step with its arguments, and what the",
      "person reviewing it wrote. A comment with no reply still needs you.",
      `Pass the returned logSignature and step numbers to ${names.revise}.`,
    ].join("\n"),
    inputSchema: readInput,
    outputSchema: Type.Object(
      {
        draftId: Type.String(),
        intent: nullableString,
        logSignature: Type.String(),
        steps: Type.Array(
          Type.Object(
            {
              step: Type.Integer({ minimum: 0 }),
              type: Type.String(),
              summary: Type.String(),
              args: Type.Record(Type.String(), Type.Any()),
            },
            CLOSED_SCHEMA,
          ),
        ),
        feedback: feedbackSchema,
        reviewUrl: reviewUrlSchema,
      },
      CLOSED_SCHEMA,
    ),
    annotations: readOnly,
    async execute(args) {
      const { draftId } = checkedArgs(readInput, args);
      const detail = (await app
        .execute("getDraft", { draftId }, { principal: context.principal })
        .catch((error: unknown) => {
          throw backendError(error);
        })) as DraftDetail;
      const steps = detail.steps.map((step, index) => ({
        step: index,
        type: commandNameOf(step.path),
        summary: step.summary,
        args: step.args,
      }));
      return {
        content: [
          {
            type: "text",
            text: [
              `Intent: ${detail.intent ?? "not stated"}`,
              `logSignature: ${detail.logSignature}`,
              "Steps:",
              ...steps.map(
                ({ step, type, args: input }) =>
                  `${step}. ${type} ${JSON.stringify(input)}`,
              ),
              detail.feedback.length
                ? "Comments from the person reviewing:"
                : "No comments from the person reviewing.",
              ...detail.feedback.map(
                (entry) =>
                  `- [${entry.feedbackId}] ${entry.message}` +
                  (entry.reply === null
                    ? " (needs a reply)"
                    : ` (you replied: ${entry.reply})`),
              ),
            ].join("\n"),
          },
        ],
        structuredContent: {
          draftId: detail.draftId,
          intent: detail.intent,
          logSignature: detail.logSignature,
          steps,
          feedback: detail.feedback,
          ...reviewLink(context, detail.draftId),
        },
      };
    },
  };

  const stepSchema = Type.Integer({
    minimum: 0,
    description: `Step number from ${names.read}.`,
  });
  const reviseInput = Type.Object(
    {
      draftId: draftIdSchema,
      logSignature: Type.String({
        description: `The logSignature from ${names.read}, proving which steps you saw.`,
      }),
      removeSteps: Type.Optional(
        Type.Array(stepSchema, { description: "Steps to take out." }),
      ),
      replaceSteps: Type.Optional(
        Type.Array(
          Type.Object({
            step: stepSchema,
            ...(
              options.commandSchema as unknown as {
                properties: Record<string, TSchema>;
              }
            ).properties,
          }),
          {
            description:
              "Commands that take the place of a step. Prefer this when later " +
              "steps depend on what the step creates, and keep the same ids.",
          },
        ),
      ),
      commands: Type.Optional(
        Type.Array(options.commandSchema, {
          description: "Commands to add after the last step.",
        }),
      ),
      intent: Type.Optional(draftIntentSchema),
      replies: Type.Optional(
        Type.Array(
          Type.Object(
            {
              feedbackId: Type.String(),
              reply: Type.String({
                minLength: 1,
                maxLength: 2000,
                description:
                  "What you changed because of this comment, or why you did not.",
              }),
            },
            CLOSED_SCHEMA,
          ),
          {
            description:
              "Answers to the person's comments. A comment you answer no " +
              "longer shows as waiting for you.",
          },
        ),
      ),
    },
    CLOSED_SCHEMA,
  );
  const reviseTool: McpTool = {
    name: names.revise,
    description: [
      "Fix a draft you made without opening a new one: remove or replace its",
      "steps, add steps, restate its intent, and answer the person's comments.",
      `Read the draft with ${names.read} first. Step numbers refer to that`,
      "reading, before any of this call's changes. Everything in one call is",
      "applied together; if any part fails, the draft stays as it was.",
      "Answer every comment you acted on in `replies`, in the same call as the",
      "fix. Nothing here publishes; the person reviews the draft again.",
      `Command types and arguments are in the ${names.batch} guide.`,
    ].join("\n"),
    inputSchema: reviseInput,
    outputSchema: Type.Object(
      {
        draftId: Type.String(),
        stepCount: Type.Integer({ minimum: 0 }),
        logSignature: Type.String(),
        reviewUrl: reviewUrlSchema,
        charts: options.chartsSchema,
      },
      CLOSED_SCHEMA,
    ),
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    async execute(args) {
      const input = checkedArgs(reviseInput, args) as {
        draftId: string;
        logSignature: string;
        removeSteps?: number[];
        replaceSteps?: DraftRevision["replaceSteps"];
        commands?: DraftRevision["commands"];
        intent?: string;
        replies?: DraftRevision["replies"];
      };
      const revision: DraftRevision = {
        draftId: input.draftId,
        expectedLogSignature: input.logSignature,
        removals: input.removeSteps ?? [],
        replaceSteps: input.replaceSteps ?? [],
        commands: input.commands ?? [],
        replies: input.replies ?? [],
        ...(input.intent === undefined ? {} : { intent: input.intent }),
      };
      let result;
      try {
        result = await options.revise(revision);
      } catch (cause) {
        const error = backendError(cause);
        if (error.message.includes("Draft changed since it was read"))
          throw new Error(
            `The draft changed since you read it. Call ${names.read} again and redo the revision against its current steps.`,
            { cause },
          );
        throw error;
      }
      return {
        content: [
          {
            type: "text",
            text: [
              `Draft ${result.draftId} now has ${plural(result.commandCount, "step")}. logSignature: ${result.logSignature}`,
              ...result.notes,
            ].join("\n"),
          },
        ],
        structuredContent: {
          draftId: result.draftId,
          stepCount: result.commandCount,
          logSignature: result.logSignature,
          ...reviewLink(context, result.draftId),
          ...(result.charts.length ? { charts: result.charts } : {}),
        },
      };
    },
  };

  return [listTool, readTool, reviseTool];
}
