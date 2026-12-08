import assert from "node:assert/strict";
import { test } from "node:test";
import { validateCommitMessage } from "./check-commit-msg.mjs";

test("accepts valid conventional commit subjects and skips git-generated messages", () => {
  for (const msg of [
    "fix(insights): preserve pending requests during StrictMode replay\n",
    "chore(all): enforce commit format in husky\n\nBody explaining tradeoff.\n",
    "Merge branch 'main' into feat/foo\n",
    'Revert "feat(web): add thing"\n',
  ]) {
    assert.deepEqual(validateCommitMessage(msg), { ok: true }, msg);
  }
});

test("rejects missing scope, trailing period, uppercase subject, and agent labels", () => {
  for (const [msg, pattern] of [
    ["fix: missing scope", /type\(scope\)/],
    ["fix(web): Trailing period.", /trailing period/],
    ["fix(web): Uppercase start", /type\(scope\)/],
    ["[codex] fix(web): add thing", /agent label/],
    ["fix(web): [claude] add thing", /agent label/],
    ["# only comment\n", /empty/],
  ]) {
    const result = validateCommitMessage(msg);
    assert.equal(result.ok, false, msg);
    assert.match(result.reason, pattern, msg);
  }
});
