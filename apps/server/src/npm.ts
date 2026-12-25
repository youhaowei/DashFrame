/** Entry of the published `dashframe` package; see scripts/build-npm.ts. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runCli } from "./cli/main";

const beside = (relative: string) =>
  fileURLToPath(new URL(relative, import.meta.url));

const { version } = JSON.parse(
  readFileSync(beside("../package.json"), "utf8"),
) as { version: string };

await runCli(process.argv.slice(2), {
  version,
  port: 3274,
  webRoot: beside("../web"),
  functionsDirectory: beside("../functions"),
});
