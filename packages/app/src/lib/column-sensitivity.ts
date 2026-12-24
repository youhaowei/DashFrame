import type { api } from "@dashframe/convex-backend/api";
import {
  cmd,
  suggestSensitivityFromValues,
  suggestSensitivityReasons,
  type ColumnAnalysis,
  type Command,
  type Field,
  type FieldSensitivityUpdate,
  type UUID,
} from "@dashframe/types";
import type { FunctionReturnType } from "convex/server";

/**
 * Why a column should not become Safe without someone looking at it. A text
 * column whose values could not be sampled counts too: its name alone does not
 * show what it holds.
 */
export function columnWarnings(
  field: Field,
  values: readonly string[],
  analysis?: ColumnAnalysis,
): { likelySensitive: string[]; unsampled: boolean } {
  // A column whose type was not recognized, such as an empty one, may be text.
  const isText = field.type === "string" || field.type === "unknown";
  return {
    likelySensitive: [
      ...suggestSensitivityReasons({ name: field.name, analysis }),
      ...(isText ? suggestSensitivityFromValues(values) : []),
    ],
    unsampled: isText && values.length === 0,
  };
}

/** The most commands the backend takes in one batch. */
const BATCH_COMMAND_LIMIT = 200;

export const countColumns = (count: number) =>
  `${count} ${count === 1 ? "column" : "columns"}`;

/**
 * Classifies columns nobody has decided on, and returns how many were still
 * undecided as the change was saved. One a person marked in the meantime keeps
 * that mark.
 */
export async function classifyUndecidedColumns(
  commitBatch: (args: {
    commands: Command[];
  }) => Promise<FunctionReturnType<typeof api.app.commitBatch>>,
  tableId: UUID,
  decisions: readonly { fieldId: UUID; updates: FieldSensitivityUpdate }[],
): Promise<number> {
  const commands = decisions.map(({ fieldId, updates }) =>
    cmd("UpdateField", {
      nodeId: tableId,
      fieldId,
      updates,
      onlyIfSensitivity: "unclassified",
    }),
  );
  let changed = commands.length;
  for (let at = 0; at < commands.length; at += BATCH_COMMAND_LIMIT) {
    const { results } = await commitBatch({
      commands: commands.slice(at, at + BATCH_COMMAND_LIMIT),
    });
    changed -= results.filter(
      ({ value }) => (value as { skipped?: boolean } | null)?.skipped,
    ).length;
  }
  return changed;
}
