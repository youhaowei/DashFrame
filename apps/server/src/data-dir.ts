import { homedir } from "node:os";
import path from "node:path";

import type { CliOptions } from "./index";

const DEFAULT_DATA_DIR = path.join(homedir(), ".DashFrame", "data");

/** Resolve host-local storage independently from the copiable project path. */
export function resolveDataDir(
  opts: CliOptions,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  return opts.dataDir ?? environment.DASHFRAME_DATA_DIR ?? DEFAULT_DATA_DIR;
}
