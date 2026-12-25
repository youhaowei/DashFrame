/** The `dashframe` command: a server, or a command for a running server. */
import path from "node:path";

import { resolveDataDir } from "../data-dir";
import { isServe, UsageError } from "./args";
import { chooseEndpoint, readEndpoints } from "./endpoint";
import type { InstalledApp } from "./installed";
import { BUILT_IN_HELP, processIo, runCommand, takeGlobalOptions } from "./run";

async function clientMain(args: string[]): Promise<number> {
  const { options, rest } = takeGlobalOptions(args);
  const [command = "help", ...commandArgs] = rest;
  const isBuiltIn = ["help", "import", "review"].includes(command);
  if (isBuiltIn && options.help) {
    processIo.out(BUILT_IN_HELP);
    return 0;
  }
  if (options.url && options.project)
    throw new UsageError("Use --url or --project, not both.");
  const named = options.url || (!options.project && process.env.DASHFRAME_URL);
  const url =
    named ||
    chooseEndpoint(
      readEndpoints(resolveDataDir({})),
      options.project && path.resolve(options.project),
    )?.url;
  if (command === "help" && !url) {
    processIo.out(BUILT_IN_HELP);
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
  // Other projects may run beside this one.
  const project = path.resolve(resolveProjectDirectory(options));
  const running = readEndpoints(resolveDataDir(options)).find(
    (endpoint) => endpoint.project === project,
  );
  if (running && !options.help) {
    const { isDashframe } = await import("./installed");
    if (await isDashframe(running.url)) {
      const message = `DashFrame is already running at ${running.url}`;
      if (!open) throw new Error(`${message}. Stop it with Ctrl+C first.`);
      processIo.out(message);
      processIo.openUrl(running.url);
      return;
    }
  }
  if (!options.help) {
    const { ensureComplete } = await import("./installed");
    await ensureComplete(installed.webRoot);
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
