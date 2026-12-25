import { PUSH_REQUEST_FILE } from "@dashframe/convex-local";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

/** Lets the pinned Convex CLI prepare the deployment an installed app sends. */
export async function stageConvexFunctions(functions: string): Promise<void> {
  const require = createRequire(import.meta.url);
  const source = path.dirname(
    require.resolve("@dashframe/convex-backend/package.json"),
  );
  const cli = path.join(
    path.dirname(require.resolve("convex/package.json")),
    "bin/main.js",
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CONVEX_AGENT_MODE: "anonymous",
    CONVEX_DISABLE_TELEMETRY: "1",
  };
  // These would win over the env file below and name a real deployment.
  for (const key of [
    "CONVEX_DEPLOYMENT",
    "CONVEX_DEPLOY_KEY",
    "CONVEX_SELF_HOSTED_URL",
    "CONVEX_SELF_HOSTED_ADMIN_KEY",
  ])
    delete env[key];
  const temporary = await mkdtemp(path.join(tmpdir(), "dashframe-push-"));
  try {
    // The CLI wants a deployment to name, but contacts none here.
    const envFile = path.join(temporary, "deploy.env");
    await writeFile(
      envFile,
      "CONVEX_SELF_HOSTED_URL=http://127.0.0.1:9\nCONVEX_SELF_HOSTED_ADMIN_KEY=none\n",
    );
    await promisify(execFile)(
      "node",
      [
        cli,
        "deploy",
        "--env-file",
        envFile,
        "--typecheck",
        "disable",
        "--codegen",
        "disable",
        "--push-all-modules",
        "--write-push-request",
        path.join(temporary, "push"),
      ],
      {
        cwd: source,
        env,
      },
    );
    const { adminKey: _, ...request } = JSON.parse(
      await readFile(path.join(temporary, "push.json"), "utf8"),
    ) as Record<string, unknown>;
    await mkdir(functions, { recursive: true });
    await writeFile(
      path.join(functions, PUSH_REQUEST_FILE),
      JSON.stringify(request),
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
