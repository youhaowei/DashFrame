import type { SharedTool } from "./contract.js";
import { inputRecord, requiredStringArray, stringValue } from "./input.js";

const COLUMN = { id: { type: "string" }, name: { type: "string" } } as const;

/** The one way an agent can get at an undecided column: a person decides. */
export const requestColumnReview: SharedTool = {
  name: "request_column_review",
  title: "Ask a person to review columns",
  description:
    "Ask a person to decide whether agents may read columns that nobody has classified yet. Ask only for columns the task needs, all in one call. It changes no access and does not wait: the person answers in DashFrame by marking each column Safe or Sensitive. Tell them the request is waiting, go on with what does not need these columns, then call wait_for_person if you have it, or read the table's column sensitivity later to see the answer. Columns already marked are returned in notRequested; do not ask again for a Sensitive one. Repeating a waiting request returns the same one.",
  inputSchema: {
    type: "object",
    properties: {
      tableId: {
        type: "string",
        description: "Data table that owns the columns.",
      },
      fieldIds: {
        type: "array",
        items: { type: "string", minLength: 1 },
        minItems: 1,
        maxItems: 100,
        description: "Field ids of the columns whose values you need.",
      },
      reason: {
        type: "string",
        minLength: 1,
        maxLength: 300,
        description:
          "What you need the values for, in one sentence. The person reads it while deciding, so write it in their language.",
      },
    },
    required: ["tableId", "fieldIds", "reason"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      requestId: { type: ["string", "null"] },
      tableId: { type: "string" },
      status: { type: "string", enum: ["pending", "nothing_to_review"] },
      columns: {
        type: "array",
        description: "Columns now waiting for a person.",
        items: {
          type: "object",
          properties: COLUMN,
          required: ["id", "name"],
        },
      },
      notRequested: {
        type: "array",
        description: "Columns a person already decided on.",
        items: {
          type: "object",
          properties: {
            ...COLUMN,
            sensitivity: { type: "string", enum: ["cleared", "sensitive"] },
          },
          required: ["id", "name", "sensitivity"],
        },
      },
      reviewUrl: {
        type: "string",
        description: "Where the person answers. Give them this link.",
      },
    },
    required: ["requestId", "tableId", "status", "columns", "notRequested"],
  },
  annotations: {
    readOnlyHint: false,
    idempotentHint: true,
    untrustedContentHint: true,
  },
  async run(port, rawInput) {
    const input = inputRecord(rawInput);
    // The backend checks the limits and that every column is in the table.
    const { requestId, tableId, dataSourceId, status, columns, notRequested } =
      await port.requestColumnReview({
        tableId: stringValue(input, "tableId"),
        fieldIds: requiredStringArray(input, "fieldIds"),
        reason: stringValue(input, "reason"),
      });
    const origin = port.appOrigin;
    return {
      requestId,
      tableId,
      status,
      columns,
      notRequested,
      ...(status === "pending" && origin
        ? {
            reviewUrl: `${origin}/data-sources/${dataSourceId}?table=${tableId}`,
          }
        : {}),
    };
  },
};
