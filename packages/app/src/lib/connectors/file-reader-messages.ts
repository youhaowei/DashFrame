import type { FileParseResult, UUID } from "@dashframe/engine";

/** One request at a time; each gets exactly one reply. */
export type FileReaderRequest =
  | { type: "open"; file: File; maxSizeMB: number }
  | { type: "parse"; index: number; tableId: UUID };

export type FileReaderReply =
  | { type: "ready" }
  | { type: "opened"; names: string[] }
  | { type: "parsed"; result: FileParseResult }
  | { type: "failed"; message: string };
