import type { SharedTool } from "./contract.js";
import { PROPOSE_CHANGE_TOOLS } from "./propose-change-tools.js";
import { PROPOSE_TOOLS } from "./propose-tools.js";
import { READ_TOOLS } from "./read-tools.js";
import { requestColumnReview } from "./review-tool.js";

export type {
  ColumnReview,
  JsonSchema,
  ProjectLists,
  RowPage,
  SharedTool,
  SharedToolPort,
  StagedDraft,
} from "./contract.js";
export {
  DATE_GROUP_HELP,
  DATE_GROUP_NAMES,
  dateGroup,
  isoDate,
} from "./dates.js";
export { inputRecord, stringValue } from "./input.js";

/** Add a tool here and MCP, the command line and WebMCP all offer it. */
export const SHARED_TOOLS: readonly SharedTool[] = [
  ...READ_TOOLS,
  requestColumnReview,
  ...PROPOSE_TOOLS,
  ...PROPOSE_CHANGE_TOOLS,
];
