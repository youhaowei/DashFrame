import type { FileSourceConnector } from "@dashframe/engine";
import { getConnectorById } from "./registry";

/** The one file-backed connector; its catalog entry says what it accepts. */
const LOCAL_FILES_CONNECTOR_ID = "local";

/** Undefined until the connector registry hydrates. */
export function localFilesConnector(): FileSourceConnector | undefined {
  const connector = getConnectorById(LOCAL_FILES_CONNECTOR_ID);
  return connector?.sourceType === "file"
    ? (connector as FileSourceConnector)
    : undefined;
}
