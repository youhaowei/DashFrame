#!/usr/bin/env bun
/** The `dashframe` command: `serve`, or a command for a running server. */
import { UsageError } from "./cli/args";
import { readEndpoint } from "./cli/endpoint";
import { resolveDataDir } from "./data-dir";
import {
  BUILT_IN_HELP,
  processIo,
  runCommand,
  takeGlobalOptions,
} from "./cli/run";

/** `dashframe --port 4000` starts a server, as `dashframe serve` does. */
function isServe([first = "help"]: readonly string[]): boolean {
  return (
    first === "serve" ||
    (first.startsWith("--") && !/^--(help|url|input|text)\b/.test(first))
  );
}

async function clientMain(args: string[]): Promise<number> {
  const { options, rest } = takeGlobalOptions(args);
  const [command = "help", ...commandArgs] = rest;
  const url =
    options.url ||
    process.env.DASHFRAME_URL ||
    readEndpoint(resolveDataDir({}))?.url;
  const isBuiltIn = ["help", "import", "review"].includes(command);
  if (isBuiltIn && (options.help || (command === "help" && !url))) {
    processIo.out(BUILT_IN_HELP);
    if (!url)
      processIo.out(
        "Start a server to see the commands for reading data and drafting.",
      );
    return 0;
  }
  if (!url)
    throw new Error(
      'No DashFrame server found. Start one with "dashframe serve", or set DASHFRAME_URL.',
    );
  const { connect } = await import("./cli/connection");
  const connection = await connect(
    url,
    options.token || process.env.DASHFRAME_TOKEN || undefined,
  );
  try {
    return await runCommand(
      connection,
      command,
      commandArgs,
      options,
      processIo,
    );
  } finally {
    await connection.close();
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  try {
    if (isServe(args)) await (await import("./index")).main(args);
    else process.exitCode = await clientMain(args);
  } catch (error) {
    console.error(
      `[dashframe] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}
