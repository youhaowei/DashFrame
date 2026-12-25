/**
 * Installs the built npm package into an empty folder with an empty home, then
 * starts it as a new user would. Run `bun run build:npm` first.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const built = path.resolve(import.meta.dirname, "../dist/npm");
const work = mkdtempSync(path.join(tmpdir(), "dashframe-npm-"));
const env = { ...process.env, HOME: work, USERPROFILE: work };
const started = [];

/** Starts the server and resolves with its address. */
function start() {
  const child = spawn(
    process.execPath,
    [path.join(work, "node_modules/dashframe/dashframe.mjs"), "serve"],
    { cwd: work, env, stdio: ["ignore", "pipe", "inherit"] },
  );
  started.push(child);
  return new Promise((resolve, reject) => {
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const url = /running at (\S+)/.exec(output)?.[1];
      if (url) resolve({ child, url });
    });
    child.on("exit", (code) =>
      reject(new Error(`dashframe stopped with ${code}: ${output}`)),
    );
  });
}

const stopped = async (child) => (await once(child, "exit"))[0];

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

try {
  const [{ filename }] = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--pack-destination", work], {
      cwd: built,
      encoding: "utf8",
    }),
  );
  execFileSync(
    "npm",
    ["install", "--prefix", work, path.join(work, filename)],
    {
      stdio: "inherit",
    },
  );

  const first = await start();
  const page = await fetch(first.url);
  assert.match(await page.text(), /<div id="root">/);
  assert.doesNotMatch(
    page.headers.get("content-security-policy"),
    /upgrade-insecure-requests/,
  );
  const runtime = await (await fetch(`${first.url}/api/runtime`)).json();
  assert.equal(runtime.convexUrl, `${first.url}/api/convex`);

  // A killed server leaves its database process; the next start must stop it
  // before opening the same database.
  const lock = path.join(work, ".DashFrame/web-project/.convex/runtime.lock");
  const { backendPid } = JSON.parse(readFileSync(lock, "utf8"));
  const killed = stopped(first.child);
  first.child.kill("SIGKILL");
  await killed;
  assert.ok(isAlive(backendPid), "expected the database process to remain");

  const second = await start();
  assert.ok(!isAlive(backendPid), "the earlier database process still runs");
  const closed = stopped(second.child);
  second.child.kill("SIGINT");
  assert.equal(await closed, 0);
  console.log("The npm package installs, starts, recovers and stops.");
} finally {
  for (const child of started) child.kill("SIGTERM");
  rmSync(work, { recursive: true, force: true });
}
