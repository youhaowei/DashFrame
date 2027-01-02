import assert from "node:assert/strict";
import { test } from "node:test";
import { main } from "./local-check.mjs";

/** Runs the check with every command passing, except what `answer` overrides. */
function certify(answer) {
  const posted = [];
  const code = main([], {
    proc: { on() {}, off() {} },
    log() {},
    warn() {},
    run(cmd, args) {
      const call = [cmd, ...args].join(" ");
      const state = /state=(\w+)/u.exec(call)?.[1];
      if (state) posted.push(state);
      const stdout = { "rev-parse": "abc1234567890", repo: "owner/repo" };
      return {
        status: 0,
        stdout: stdout[args[0]] ?? "",
        stderr: "",
        ...answer(call, posted),
      };
    },
  });
  return { code, posted };
}

test("certifies a commit only when the whole run held", () => {
  assert.deepEqual(
    certify(() => undefined),
    { code: 0, posted: ["pending", "success"] },
  );

  // Both submodules set `ignore = dirty`, so a plain `git status` hides them.
  const dirtySubmodule = certify(
    (call) =>
      call.startsWith("git status") &&
      call.includes("--ignore-submodules=none") && {
        stdout: " M libs/wystack",
      },
  );
  assert.deepEqual(dirtySubmodule, { code: 2, posted: [] });

  const finalStatusFailed = certify(
    (call, posted) =>
      call.startsWith("git status") && posted.length > 0 && { status: 128 },
  );
  assert.deepEqual(finalStatusFailed, {
    code: 1,
    posted: ["pending", "error"],
  });

  const resultNotRecorded = certify(
    (call) => call.includes("state=success") && { status: 1 },
  );
  assert.equal(resultNotRecorded.code, 1);

  const interrupted = certify(
    (call) => call === "bun run check" && { status: 1, signal: "SIGINT" },
  );
  assert.deepEqual(interrupted, { code: 130, posted: ["pending", "error"] });
});
