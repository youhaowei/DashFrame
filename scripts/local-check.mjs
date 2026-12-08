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
    signal: result.signal ?? null,
    stdout: (result.stdout || "").trim(),
    stderr: (result.stderr || result.error?.message || "").trim(),
  };
}

export function duration(ms) {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const mins = Math.floor(seconds / 60);
  const rem = String(seconds % 60).padStart(2, "0");
  return `${mins}m${rem}s`;
}

export function describe(state, ms, behind) {
  const base = {
    success: "bun run check & format:check passed locally",
    failure: "bun run check or format:check failed locally",
    pending: "bun run check running locally",
  }[state];
  const suffix = ms === null ? "" : ` in ${duration(ms)}`;
  const parts = [`${base}${suffix}`];
  if (behind > 0) parts.push(`${behind} behind main`);
  return parts.join(", ").slice(0, 140);
}

export function main(
  argv = process.argv.slice(2),
  {
    run = exec,
    now = Date.now,
    log = console.log,
    warn = console.error,
    proc = process,
  } = {},
) {
  if (argv.some((arg) => arg !== "--no-post")) {
    warn(USAGE);
    return 2;
  }
  const post = !argv.includes("--no-post");
  const git = (...args) => run("git", args);

  const dirty = git("status", "--porcelain", "--ignore-submodules=none");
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
      const msg = /No commit found|422/.test(error)
        ? `${sha.slice(0, 9)} is not on GitHub yet; push it and rerun.`
        : `Not recording on GitHub: ${error}`;
      warn(msg);
      repo = null;
    }
  }

  let finalized = false;
  let interruptedSignal = null;
  const onSignal = (sig) => {
    interruptedSignal = sig;
  };
  if (repo && proc?.on) {
    proc.on("SIGINT", onSignal);
    proc.on("SIGTERM", onSignal);
  }

  try {
    const started = now();
    const check = run("bun", ["run", "check"], { inherit: true });
    let signal = interruptedSignal || check.signal || null;
    let fmt = { status: check.status, signal: null };
    if (!signal && check.status === 0) {
      fmt = run("bun", ["run", "format:check"], { inherit: true });
      signal = interruptedSignal || fmt.signal || null;
    }
    const elapsed = now() - started;

    if (signal) {
      if (repo) {
        const error = setStatus("error", `local check interrupted (${signal})`);
        finalized = true;
        if (error) warn(`Could not record error on GitHub: ${error}`);
      }
      warn(`local check interrupted by ${signal}.`);
      return signal === "SIGINT" ? 130 : 143;
    }

    const code = check.status === 0 ? fmt.status : check.status;
    const after = git("rev-parse", "HEAD");
    const afterDirty = git("status", "--porcelain", "--ignore-submodules=none");
    const moved =
      after.status !== 0 ||
      afterDirty.status !== 0 ||
      after.stdout !== sha ||
      afterDirty.stdout !== "";
    if (moved) {
      warn(
        "HEAD or the working tree changed (or git check failed) during the check; refusing to record a pass.",
      );
    }

    let postFailed = false;
    if (repo) {
      let state = code === 0 ? "success" : "failure";
      if (moved) state = "error";
      const description = moved
        ? "tree changed while local check ran"
        : describe(state, elapsed, behind);
      const error = setStatus(state, description);
      finalized = true;
      if (error) {
        postFailed = true;
        warn(`Could not record ${state} on GitHub: ${error}`);
      } else {
        log(`${CONTEXT}: ${state} on ${sha.slice(0, 9)} (${description})`);
      }
    } else {
      const outcome = code === 0 ? "passed" : "failed";
      log(
        `local check ${outcome} on ${sha.slice(0, 9)} in ${duration(elapsed)}; not recorded on GitHub.`,
      );
    }
    return (moved || postFailed) && code === 0 ? 1 : code;
  } catch (err) {
    if (repo && !finalized) {
      const error = setStatus("error", "local check interrupted");
      finalized = true;
      if (error) warn(`Could not record error on GitHub: ${error}`);
    }
    throw err;
  } finally {
    if (repo && proc?.off) {
      proc.off("SIGINT", onSignal);
      proc.off("SIGTERM", onSignal);
    }
  }
}

const invoked =
  process.argv[1] &&
  realpathSync(process.argv[1]) ===
    realpathSync(fileURLToPath(import.meta.url));
if (invoked) {
  process.exitCode = main();
}
