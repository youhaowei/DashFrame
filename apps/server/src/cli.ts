#!/usr/bin/env bun
/** The `dashframe` command in a source checkout. */
import { runCli } from "./cli/main";

if (import.meta.main) await runCli(process.argv.slice(2));
