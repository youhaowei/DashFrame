/** The `dashframe` command: a server, or a command for a running server. */
import path from "node:path";

import { resolveDataDir } from "../data-dir";
import { UsageError } from "./args";
import { readEndpoint } from "./endpoint";
import type { InstalledApp } from "./installed";
import { BUILT_IN_HELP, processIo, runCommand, takeGlobalOptions } from "./run";

/** `dashframe --port 4000` starts a server, as `dashframe serve` does. */
function isServe([first = "help"]: readonly string[]): boolean {
  return (
    first === "serve" ||
    (first.startsWith("--") &&
      !/^--(help|version|url|input|text)\b/.test(first))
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
  const { connect } = await import("./connection");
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

/** Starts the published package's server; with no arguments, opens it too. */
async function installedMain(
  args: string[],
  installed: InstalledApp,
): Promise<void> {
  const open = args.length === 0;
  const { main, parseArgs, resolveProjectDirectory } = await import("../index");
  const options = parseArgs(args);
  const running = readEndpoint(resolveDataDir(options));
  // Another project may run beside this one.
  if (
    running?.project === path.resolve(resolveProjectDirectory(options)) &&
    !options.help
  ) {
    const { isDashframe } = await import("./installed");
    if (await isDashframe(running.url)) {
      const message = `DashFrame is already running at ${running.url}`;
      if (!open) throw new Error(`${message}. Stop it with Ctrl+C first.`);
      processIo.out(message);
      processIo.openUrl(running.url);
      return;
    }
  }
  const url = await main(args, installed);
  if (open && url) processIo.openUrl(url);
}

export async function runCli(
  args: string[],
  installed?: InstalledApp,
): Promise<void> {
  try {
    if (installed && args[0] === "--version") processIo.out(installed.version);
    else if (installed && (args.length === 0 || isServe(args)))
      await installedMain(args, installed);
    else if (isServe(args)) await (await import("../index")).main(args);
    else process.exitCode = await clientMain(args);
  } catch (error) {
    console.error(
      `[dashframe] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}
