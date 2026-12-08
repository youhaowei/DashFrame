import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTEXT, describe, duration, main } from "./local-check.mjs";

test("formats duration and status descriptions", () => {
  assert.equal(duration(42_000), "42s");
  assert.equal(duration(125_000), "2m05s");
  assert.match(describe("success", 12_000, 0), /passed locally in 12s$/);
  assert.match(describe("failure", 70_000, 3), /1m10s, 3 behind main$/);
});

test("refuses dirty working trees without touching GitHub", () => {
  const warnings = [];
  const calls = [];
  const code = main([], {
    run: (cmd, args) => {
      calls.push([cmd, args]);
      return { status: 0, stdout: " M AGENTS.md", stderr: "" };
    },
    warn: (m) => warnings.push(m),
  });
  assert.equal(code, 2);
  assert.equal(calls.length, 1);
  assert.match(warnings[0], /working tree has changes/);
});

test("posts pending and success statuses on a clean pushed commit", () => {
  const statuses = [];
  const logs = [];
  let tick = 1000;
  const code = main([], {
    now: () => {
      tick += 5000;
      return tick;
    },
    log: (m) => logs.push(m),
    warn: () => {},
    run: (cmd, args) => {
      if (cmd === "git" && args[0] === "status") {
        return { status: 0, stdout: "", stderr: "" };
      }
      if (cmd === "git" && args[0] === "rev-parse") {
        return { status: 0, stdout: "abc1234567890", stderr: "" };
      }
      if (cmd === "git" && args[0] === "rev-list") {
        return { status: 0, stdout: "0", stderr: "" };
      }
      if (cmd === "gh" && args[0] === "repo") {
        return { status: 0, stdout: "youhaowei/DashFrame", stderr: "" };
      }
      if (cmd === "gh" && args[0] === "api") {
        statuses.push(args.join(" "));
        return { status: 0, stdout: "", stderr: "" };
      }
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(code, 0);
  assert.equal(statuses.length, 2);
  assert.match(statuses[0], new RegExp(`context=${CONTEXT}`));
  assert.match(statuses[0], /state=pending/);
  assert.match(statuses[1], /state=success/);
  assert.match(logs[0], /local\/check: success on abc123456/);
});
