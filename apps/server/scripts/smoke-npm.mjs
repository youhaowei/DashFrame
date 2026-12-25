/**
 * Installs the npm package into an empty folder with an empty home, then starts
 * it as a new user would. Takes a packed .tgz; without one, it packs what
 * `bun run build:npm` built.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const built = path.resolve(import.meta.dirname, "../dist/npm");
// npm is a .cmd file on Windows, which only a shell can run.
const npm = (...args) =>
  execFileSync("npm", args, {
    encoding: "utf8",
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "inherit"],
  });
const pack = () => {
  const output = npm("pack", built, "--json", "--pack-destination", work);
  return path.join(work, JSON.parse(output)[0].filename);
};
const work = mkdtempSync(path.join(tmpdir(), "dashframe-npm-"));
const env = { ...process.env, HOME: work, USERPROFILE: work };
const lock = path.join(work, ".DashFrame/web-project/.convex/runtime.lock");
const started = [];

/** Starts the server and resolves with its address. */
function start(...options) {
  const child = spawn(
    process.execPath,
    [
      path.join(work, "node_modules/dashframe/dashframe.mjs"),
      "serve",
      ...options,
    ],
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
  const packed = path.resolve(process.argv[2] ?? pack());
  npm("install", "--prefix", work, packed);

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
  const { backendPid } = JSON.parse(readFileSync(lock, "utf8"));
  const killed = stopped(first.child);
  first.child.kill("SIGKILL");
  await killed;
  assert.ok(isAlive(backendPid), "expected the database process to remain");

  const token = "smoke";
  const second = await start("--token", token);
  assert.ok(!isAlive(backendPid), "the earlier database process still runs");
  // Goes through the generated key and the encrypted files.
  const issued = await fetch(`${second.url}/api/host/issueAccessCredential`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "smoke" }),
  });
  assert.equal(issued.status, 200, await issued.text());
  const closed = stopped(second.child);
  second.child.kill("SIGINT");
  // Windows has no signals; there this ends the process at once.
  if (process.platform !== "win32") assert.equal(await closed, 0);
  console.log("The npm package installs, starts, recovers and stops.");
} finally {
  for (const child of started) child.kill("SIGTERM");
  // Windows ends the server without letting it stop its database.
  if (process.platform === "win32" && existsSync(lock))
    process.kill(JSON.parse(readFileSync(lock, "utf8")).backendPid);
  rmSync(work, { recursive: true, force: true, maxRetries: 10 });
}
