/**
 * Reads one uploaded file off the page's thread, where a large file would
 * freeze the page for as long as it takes. See background-file-connector.ts.
 */
import { LocalFileConnector } from "@dashframe/connector-local";
import type { FileTable } from "@dashframe/engine";
import type {
  FileReaderReply,
  FileReaderRequest,
} from "./file-reader-messages";

const scope = globalThis as unknown as {
  onmessage: (event: MessageEvent<FileReaderRequest>) => void;
  postMessage(message: FileReaderReply, transfer?: Transferable[]): void;
};

let tables: FileTable[] = [];

async function answer(request: FileReaderRequest): Promise<void> {
  if (request.type === "open") {
    const connector = new LocalFileConnector({ maxSizeMB: request.maxSizeMB });
    tables = await connector.openTables(request.file);
    scope.postMessage({
      type: "opened",
      names: tables.map(({ name }) => name),
    });
    return;
  }
  const result = await tables[request.index]!.parse(request.tableId);
  scope.postMessage({ type: "parsed", result }, [
    result.arrowBuffer.buffer as ArrayBuffer,
  ]);
}

scope.onmessage = ({ data }) => {
  answer(data).catch((error: unknown) => {
    scope.postMessage({
      type: "failed",
      message: error instanceof Error ? error.message : "Failed to read file",
    });
  });
};
scope.postMessage({ type: "ready" });
