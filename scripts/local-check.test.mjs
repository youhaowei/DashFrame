import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTEXT, main } from "./local-check.mjs";

const stubProc = { on() {}, off() {} };

test("refuses dirty working trees (including submodules) without touching GitHub", () => {
  const warnings = [];
  const calls = [];
  const code = main([], {
    proc: stubProc,
    run: (cmd, args) => {
      calls.push([cmd, args]);
      return { status: 0, stdout: " M libs/wystack", stderr: "" };
    },
    warn: (m) => warnings.push(m),
  });
  assert.equal(code, 2);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [
    "git",
    ["status", "--porcelain", "--ignore-submodules=none"],
  ]);
  assert.match(warnings[0], /working tree has changes/);
});

test("posts pending and success statuses on a clean pushed commit", () => {
  const statuses = [];
  const logs = [];
  let tick = 1000;
  const code = main([], {
    proc: stubProc,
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

test("posts error and fails when final git status fails", () => {
  const statuses = [];
  let statusCalls = 0;
  const code = main([], {
    proc: stubProc,
    now: () => 1000,
    log: () => {},
    warn: () => {},
    run: (cmd, args) => {
      if (cmd === "git" && args[0] === "status") {
        statusCalls += 1;
        return statusCalls === 1
          ? { status: 0, stdout: "", stderr: "" }
          : { status: 128, stdout: "", stderr: "git error" };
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
  assert.equal(code, 1);
  assert.match(statuses[1], /state=error/);
});

test("returns nonzero when final GitHub status post fails", () => {
  let apiCalls = 0;
  const code = main([], {
    proc: stubProc,
    now: () => 1000,
    log: () => {},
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
        apiCalls += 1;
        return apiCalls === 1
          ? { status: 0, stdout: "", stderr: "" }
          : { status: 1, stdout: "", stderr: "network error" };
      }
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(code, 1);
});

test("posts error status if bun run check is interrupted by SIGINT", () => {
  const statuses = [];
  const code = main([], {
    proc: stubProc,
    now: () => 1000,
    log: () => {},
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
      if (cmd === "bun") {
        return { status: 1, signal: "SIGINT", stdout: "", stderr: "" };
      }
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(code, 130);
  assert.match(statuses[1], /state=error/);
  assert.match(statuses[1], /interrupted/);
});
