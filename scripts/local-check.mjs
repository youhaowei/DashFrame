#!/usr/bin/env node
// Run `bun run check` + `bun run format:check` on a clean tree and post the `local/check` status on GitHub.
// Usage: node scripts/local-check.mjs [--no-post]
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const CONTEXT = "local/check";
const USAGE = "Usage: node scripts/local-check.mjs [--no-post]";

export function exec(command, args, { inherit = false } = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: inherit ? "inherit" : "pipe",
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: result.error ? 127 : (result.status ?? 1),
    stdout: (result.stdout || "").trim(),
    stderr: (result.stderr || result.error?.message || "").trim(),
  };
}

export function duration(ms) {
  const seconds = Math.round(ms / 1000);
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

export function describe(state, ms, behind) {
  const base = {
    success: "bun run check & format:check passed locally",
    failure: "bun run check or format:check failed locally",
    pending: "bun run check running locally",
  }[state];
  const parts = [base + (ms === null ? "" : ` in ${duration(ms)}`)];
  if (behind > 0) parts.push(`${behind} behind main`);
  return parts.join(", ").slice(0, 140);
}

export function main(
  argv = process.argv.slice(2),
  { run = exec, now = Date.now, log = console.log, warn = console.error } = {},
) {
  if (argv.some((arg) => arg !== "--no-post")) {
    warn(USAGE);
    return 2;
  }
  const post = !argv.includes("--no-post");
  const git = (...args) => run("git", args);

  const dirty = git("status", "--porcelain");
  if (dirty.status !== 0) {
    warn(dirty.stderr || "git status failed");
    return 2;
  }
  if (dirty.stdout) {
    warn(
      "The working tree has changes; commit or set them aside so local/check certifies one commit.",
    );
    return 2;
  }
  const head = git("rev-parse", "HEAD");
  if (head.status !== 0) {
    warn(head.stderr || "git rev-parse failed");
    return 2;
  }
  const sha = head.stdout;

  git("fetch", "--quiet", "origin", "main");
  const behindResult = git("rev-list", "--count", `${sha}..origin/main`);
  const behind =
    behindResult.status === 0 ? Number(behindResult.stdout) || 0 : 0;

  let repo = null;
  const setStatus = (state, description) => {
    const result = run("gh", [
      "api",
      "--method",
      "POST",
      `repos/${repo}/statuses/${sha}`,
      "-f",
      `state=${state}`,
      "-f",
      `context=${CONTEXT}`,
      "-f",
      `description=${description}`,
    ]);
    return result.status === 0 ? null : result.stderr || "gh api failed";
  };
  if (post) {
    const view = run("gh", [
      "repo",
      "view",
      "--json",
      "nameWithOwner",
      "-q",
      ".nameWithOwner",
    ]);
    if (view.status === 0 && view.stdout) repo = view.stdout;
    else
      warn(`Not recording on GitHub: ${view.stderr || "gh repo view failed"}`);
  }
  if (repo) {
    const error = setStatus("pending", describe("pending", null, behind));
    if (error) {
      warn(
        /No commit found|422/.test(error)
          ? `${sha.slice(0, 9)} is not on GitHub yet; push it and rerun.`
          : `Not recording on GitHub: ${error}`,
      );
      repo = null;
    }
  }

  const started = now();
  const check = run("bun", ["run", "check"], { inherit: true });
  const fmt =
    check.status === 0
      ? run("bun", ["run", "format:check"], { inherit: true })
      : { status: check.status };
  const elapsed = now() - started;
  const code = check.status !== 0 ? check.status : fmt.status;

  const after = git("rev-parse", "HEAD");
  const afterDirty = git("status", "--porcelain");
  const moved = after.stdout !== sha || afterDirty.stdout !== "";
  if (moved) {
    warn(
      "HEAD or the working tree changed during the check; refusing to record a pass.",
    );
  }

  if (repo) {
    let state = code === 0 ? "success" : "failure";
    if (moved) state = "error";
    const description = moved
      ? "tree changed while local check ran"
      : describe(state, elapsed, behind);
    const error = setStatus(state, description);
    if (error) warn(`Could not record ${state} on GitHub: ${error}`);
    else log(`${CONTEXT}: ${state} on ${sha.slice(0, 9)} (${description})`);
  } else {
    log(
      `local check ${code === 0 ? "passed" : "failed"} on ${sha.slice(0, 9)} in ${duration(elapsed)}; not recorded on GitHub.`,
    );
  }
  return moved && code === 0 ? 1 : code;
}

const invoked =
  process.argv[1] &&
  realpathSync(process.argv[1]) ===
    realpathSync(fileURLToPath(import.meta.url));
if (invoked) {
  process.exitCode = main();
}
