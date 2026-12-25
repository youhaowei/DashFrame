/**
 * The `dashframe` commands that talk to a running server. Tool commands come
 * from the server's own MCP tool list, so the command line can do exactly what
 * an MCP client can: read, and stage drafts. It has no way to publish.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  flagChoices,
  flagKind,
  jsonShape,
  kebab,
  parseToolArgs,
  UsageError,
  type JsonSchemaLike,
} from "./args";
import type { CliTool, Connection } from "./connection";

export const BUILT_IN_HELP = `Usage: dashframe <command> [options]

  (no command)          Start DashFrame and open it in the browser
                        (npm package only; a checkout prints this help)
  serve                 Start a DashFrame server (dashframe serve --help)
  import <file>         Import a CSV, TSV, Excel or JSON file
                          --name <name>        Table name (default: file name)
                          --replace <tableId>  Put the file's rows in this table
                          --sheet <name>       Which sheet of an Excel file
  review [draftId]      Open a draft's review page in the browser
                          --print              Only print the address

Commands print JSON. Each command stands alone, so pass --draft-id to add to a
draft that an earlier command returned.

Publishing a draft is a person's decision, made on its review page, so there is
no command for it.

Options for every command except serve:
  --url <url>       Server address (default: DASHFRAME_URL, or the server
                    running on this computer)
  --project <dir>   Use the running server that has this project open; needed
                    when more than one is
  --token <token>   Access token (default: DASHFRAME_TOKEN)
  --input <json>    A tool's whole input as JSON; @file reads a file, - reads
                    standard input. Flags override it.
  --text            Print a tool's text answer instead of its JSON
  --help            Show help for a command
`;

export interface CliIo {
  out(text: string): void;
  openUrl(url: string): void;
  readInput(source: string): string;
}

export const processIo: CliIo = {
  out: (text) => {
    process.stdout.write(`${text}\n`);
  },
  openUrl(url) {
    const [command, ...args] = {
      darwin: ["open"],
      win32: ["rundll32", "url.dll,FileProtocolHandler"],
    }[process.platform as string] ?? ["xdg-open"];
    const child = spawn(command!, [...args, url], {
      detached: true,
      stdio: "ignore",
    });
    // The address is printed either way.
    child.on("error", () => undefined);
    child.unref();
  },
  readInput: (source) => readFileSync(source === "-" ? 0 : source, "utf8"),
};

export interface GlobalOptions {
  url?: string;
  project?: string;
  token?: string;
  input?: string;
  text: boolean;
  help: boolean;
}

/** Takes the options every command shares out of the argument list. */
export function takeGlobalOptions(args: readonly string[]): {
  options: GlobalOptions;
  rest: string[];
} {
  const options: GlobalOptions = { text: false, help: false };
  const rest: string[] = [];
  /** Whether the argument before was a command's own flag, awaiting a value. */
  let afterFlag = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const isValue = afterFlag;
    afterFlag = false;
    const match = /^--(url|project|token|input)(?:=([\s\S]*))?$/.exec(arg);
    if (match) {
      const value = match[2] ?? args[++index];
      if (value === undefined) throw new UsageError(`${arg} needs a value.`);
      options[match[1] as "url" | "project" | "token" | "input"] = value;
    } else if (arg === "--text") options.text = true;
    else if (arg === "--help" || (arg === "-h" && !isValue))
      options.help = true;
    else {
      rest.push(arg);
      // `review --print` is a switch, so nothing after it is its value.
      afterFlag = /^--(?!print$)[^=]*$/.test(arg);
    }
  }
  return { options, rest };
}

function firstSentence(text = ""): string {
  const line = text.replace(/\s+/g, " ").trim();
  const end = line.search(/[.:](\s|$)/);
  const sentence = end === -1 ? line : line.slice(0, end);
  return sentence.length > 72 ? `${sentence.slice(0, 71)}…` : sentence;
}

function toolList(tools: readonly CliTool[]): string {
  const width = Math.max(...tools.map(({ name }) => name.length)) + 2;
  return [
    "Commands from this server (dashframe <command> --help for details):",
    ...tools.map(
      (tool) =>
        `  ${kebab(tool.name).padEnd(width)}${tool.title ?? firstSentence(tool.description)}`,
    ),
  ].join("\n");
}

function flagLine(name: string, schema: JsonSchemaLike, required: boolean) {
  const choices = flagChoices(schema);
  const value = choices.length ? choices.join("|") : flagKind(schema);
  const lines = [
    `  --${kebab(name)} <${value}>${required ? "  (required)" : ""}`,
  ];
  if (schema.description) lines.push(`      ${schema.description}`);
  const shape = jsonShape(
    flagKind(schema) === "array" ? (schema.items ?? {}) : schema,
  );
  if (/[{[]/.test(shape)) lines.push(`      JSON: ${shape}`);
  if (flagKind(schema) === "array")
    lines.push("      Repeat the flag, or give a JSON array.");
  return lines.join("\n");
}

function toolHelp(tool: CliTool): string {
  const required = new Set(tool.inputSchema.required);
  const flags = Object.entries(tool.inputSchema.properties ?? {});
  return [
    `Usage: dashframe ${kebab(tool.name)} [options]`,
    "",
    tool.description ?? "",
    "",
    ...(flags.length ? ["Options:"] : ["This command takes no options."]),
    ...flags.map(([name, schema]) =>
      flagLine(name, schema, required.has(name)),
    ),
  ].join("\n");
}

function parseInput(source: string | undefined, io: CliIo) {
  if (source === undefined) return {};
  let text = source;
  if (source === "-") text = io.readInput("-");
  else if (source.startsWith("@")) text = io.readInput(source.slice(1));
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new UsageError("--input must be valid JSON.");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new UsageError("--input must be a JSON object.");
  return value as Record<string, unknown>;
}

const IMPORT_SCHEMA: JsonSchemaLike = {
  properties: {
    file: { type: "string" },
    name: { type: "string" },
    replace: { type: "string" },
    sheet: { type: "string" },
  },
  required: ["file"],
};
const REVIEW_SCHEMA: JsonSchemaLike = {
  properties: { draftId: { type: "string" }, print: { type: "boolean" } },
};

interface ReviewableDraft {
  draftId: string;
  title?: string | null;
  reviewUrl?: string;
}

async function draftCall<T>(
  connection: Connection,
  tool: string,
  input: Record<string, unknown>,
): Promise<T> {
  const { isError, text, data } = await connection.call(tool, input);
  if (isError) throw new Error(text);
  return data as T;
}

const namedDraft = (connection: Connection, draftId: string) =>
  draftCall<ReviewableDraft>(connection, "read_draft", { draftId });

async function onlyDraft(connection: Connection): Promise<ReviewableDraft> {
  const { drafts } = await draftCall<{ drafts: ReviewableDraft[] }>(
    connection,
    "list_drafts",
    {},
  );
  if (!drafts[0])
    throw new Error(
      "None of your drafts are waiting. To open one made with an access credential, name it: dashframe review <draftId>",
    );
  if (drafts.length > 1)
    throw new UsageError(
      [
        "More than one draft is waiting. Name one:",
        ...drafts.map(
          ({ draftId, title }) => `  ${draftId}  ${title ?? "Empty draft"}`,
        ),
      ].join("\n"),
    );
  return drafts[0];
}

async function review(connection: Connection, args: string[], io: CliIo) {
  // The draft id may come bare, although it is optional.
  const [first, ...others] = args;
  const { draftId, print } = parseToolArgs(
    REVIEW_SCHEMA,
    first && !first.startsWith("--") ? ["--draft-id", first, ...others] : args,
  ) as { draftId?: string; print?: boolean };
  // By id, a person can also open a draft that an access credential made.
  const draft = draftId
    ? await namedDraft(connection, draftId)
    : await onlyDraft(connection);
  if (!draft.reviewUrl)
    throw new Error(
      "This server has no web address. Open Drafts in the DashFrame app to review it.",
    );
  if (!print) io.openUrl(draft.reviewUrl);
  return { draftId: draft.draftId, reviewUrl: draft.reviewUrl };
}

/** Runs one command and returns the process exit code. */
export async function runCommand(
  connection: Connection,
  command: string,
  args: string[],
  options: GlobalOptions,
  io: CliIo,
): Promise<number> {
  const json = (value: unknown) => io.out(JSON.stringify(value, null, 2));
  if (command === "help") {
    io.out(`${BUILT_IN_HELP}\n${toolList(connection.tools)}`);
    return 0;
  }
  if (command === "import") {
    // Loaded on use: parsing files pulls in the Arrow writer.
    const { importFile } = await import("./import-file");
    json(
      await importFile(
        connection,
        parseToolArgs(IMPORT_SCHEMA, args) as {
          file: string;
          name?: string;
          replace?: string;
          sheet?: string;
        },
      ),
    );
    return 0;
  }
  if (command === "review") {
    json(await review(connection, args, io));
    return 0;
  }
  const tool = connection.tools.find(
    (candidate) => kebab(candidate.name) === kebab(command),
  );
  if (!tool) {
    if (/^publish/i.test(command))
      throw new UsageError(
        "Publishing is a person's decision, made on the review page. Open it with: dashframe review <draftId>",
      );
    throw new UsageError(
      `Unknown command "${command}". Run "dashframe help" to see them all.`,
    );
  }
  if (options.help) {
    io.out(toolHelp(tool));
    return 0;
  }
  const outcome = await connection.call(
    tool.name,
    parseToolArgs(tool.inputSchema, args, parseInput(options.input, io)),
  );
  if (outcome.isError) throw new Error(outcome.text);
  if (options.text || outcome.data === undefined) io.out(outcome.text);
  else json(outcome.data);
  return 0;
}
