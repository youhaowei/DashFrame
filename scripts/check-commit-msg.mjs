#!/usr/bin/env node
// Enforce DashFrame's Conventional Commit subject format and ban agent labels.
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SUBJECT_RE =
  /^(feat|fix|docs|style|refactor|perf|test|chore|revert)\([a-z0-9-]+\): [a-z].+$/;
const AGENT_LABEL_RE = /\[(codex|claude|gemini|cursor|ai|bot)\]/i;
const SKIP_PREFIX_RE = /^(Merge |Revert "|fixup! |squash! |amend! )/;

export function validateCommitMessage(raw) {
  const subject = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("#"));

  if (!subject) {
    return { ok: false, reason: "Commit message subject is empty." };
  }
  if (SKIP_PREFIX_RE.test(subject)) {
    return { ok: true };
  }
  if (AGENT_LABEL_RE.test(subject)) {
    return {
      ok: false,
      reason: `Remove agent label from commit subject: "${subject}"`,
    };
  }
  if (subject.endsWith(".")) {
    return {
      ok: false,
      reason: `Omit the trailing period from commit subject: "${subject}"`,
    };
  }
  if (!SUBJECT_RE.test(subject)) {
    return {
      ok: false,
      reason: `Commit subject must match "type(scope): lowercase imperative subject" (got "${subject}")`,
    };
  }
  return { ok: true };
}

export function main(argv = process.argv.slice(2)) {
  const msgPath = argv[0];
  if (!msgPath) {
    console.error("Usage: node scripts/check-commit-msg.mjs <commit-msg-file>");
    return 2;
  }
  const result = validateCommitMessage(readFileSync(msgPath, "utf8"));
  if (!result.ok) {
    console.error(`[commit-msg] ${result.reason}`);
    return 1;
  }
  return 0;
}

const invoked =
  process.argv[1] &&
  realpathSync(process.argv[1]) ===
    realpathSync(fileURLToPath(import.meta.url));
if (invoked) {
  process.exitCode = main();
}
