import { LocalFileConnector } from "@dashframe/connector-local";
import type { FileParseResult, FileTable, UUID } from "@dashframe/engine";
import type {
  FileReaderReply,
  FileReaderRequest,
} from "./file-reader-messages";

/** The next message of `type`; any other outcome rejects. */
function reply<Type extends FileReaderReply["type"]>(
  worker: Worker,
  type: Type,
  signal?: AbortSignal,
): Promise<Extract<FileReaderReply, { type: Type }>> {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<FileReaderReply>) => {
      if (data.type === type)
        resolve(data as Extract<FileReaderReply, { type: Type }>);
      else if (data.type === "failed") reject(new Error(data.message));
    };
    worker.onerror = () =>
      reject(
        new Error(
          "Couldn't read this file. It may need more memory than the browser allows.",
        ),
      );
    signal?.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}

/** A started worker, or undefined where the page may not run one. */
async function startReader(): Promise<Worker | undefined> {
  if (typeof Worker === "undefined") return undefined;
  let worker: Worker | undefined;
  try {
    worker = new Worker(new URL("./file-reader.worker.ts", import.meta.url), {
      type: "module",
    });
    await reply(worker, "ready");
    return worker;
  } catch {
    worker?.terminate();
    return undefined;
  }
}

/**
 * Reads local files in a worker, so the page stays usable while a large file
 * is read. Without workers the file is read on the page, as before.
 */
export class BackgroundFileConnector extends LocalFileConnector {
  /** Reads one table, then stops the worker, which holds the whole file. */
  override async parse(file: File, tableId: UUID): Promise<FileParseResult> {
    const reading = new AbortController();
    try {
      const [table] = await this.openTables(file, reading.signal);
      return await table!.parse(tableId);
    } finally {
      reading.abort();
    }
  }

  override async openTables(
    file: File,
    signal?: AbortSignal,
  ): Promise<FileTable[]> {
    const worker = await startReader();
    if (!worker) return super.openTables(file);
    const ask = <Type extends FileReaderReply["type"]>(
      request: FileReaderRequest,
      type: Type,
    ) => {
      const answer = reply(worker, type, signal);
      worker.postMessage(request);
      return answer;
    };
    signal?.addEventListener("abort", () => worker.terminate(), { once: true });
    const { names } = await ask(
      { type: "open", file, maxSizeMB: this.maxSizeMB },
      "opened",
    );
    return names.map((name, index) => ({
      name,
      parse: async (tableId) =>
        (await ask({ type: "parse", index, tableId }, "parsed")).result,
    }));
  }
}
