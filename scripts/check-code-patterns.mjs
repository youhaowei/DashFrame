#!/usr/bin/env node
// Holds a few code patterns that lint cannot ban outright, because the
// existing code already has many of them. Only files a branch changes are
// checked: a file may not gain hits of any one rule against its merge-base
// version, and a new file starts at zero. Existing hits stay until someone
// removes them, so the counts can only go down.
//
// RULES below is the documentation: each entry says what it rejects and what
// to write instead, and that text is what the failure prints. A hit that has
// to stay takes a comment on the line above it:
//   // oxlint-disable-next-line dashframe/<rule> -- <reason>
//
// Usage: node scripts/check-code-patterns.mjs [<base-ref>]
// Exit code: 0 = no new hits, 1 = new hits, 78 = no base to compare with.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  commentBody,
  commentRanges,
} from "./check-disable-directive-policy.mjs";
import { parseDisableDirective } from "./oxlint-plugin-dashframe.mjs";

const { SyntaxKind } = ts;

function returnsNothing(handler) {
  let { body } = handler;
  if (ts.isBlock(body)) return body.statements.length === 0;
  while (ts.isParenthesizedExpression(body)) body = body.expression;
  return (
    body.kind === SyntaxKind.NullKeyword ||
    // `void 0`, not `void report(error)`.
    (ts.isVoidExpression(body) && ts.isNumericLiteral(body.expression)) ||
    (ts.isIdentifier(body) && body.text === "undefined")
  );
}

function isFunctionExpression(node) {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

export const RULES = {
  "no-type-assertion": {
    advice:
      "`as T` and `x!` tell the compiler something nobody checked. Narrow with a check, parse the value, or fix the type at its source. `as const`, `satisfies` and `list[index]!` are fine.",
    matches(node) {
      if (ts.isNonNullExpression(node)) {
        // The compiler cannot follow an index that is known to be in range.
        return !ts.isElementAccessExpression(node.expression);
      }
      if (ts.isTypeAssertionExpression(node)) return true;
      // `x as unknown as T` is one assertion: only the outer one counts.
      return (
        ts.isAsExpression(node) &&
        !ts.isConstTypeReference(node.type) &&
        !ts.isAsExpression(node.parent)
      );
    },
  },
  "no-swallowed-error": {
    advice:
      "`.catch(() => {})` hides the failure from the person and from the logs. Report it, show the failed state, or let it throw.",
    matches(node) {
      return (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "catch" &&
        node.arguments.length > 0 &&
        isFunctionExpression(node.arguments[0]) &&
        returnsNothing(node.arguments[0])
      );
    },
  },
  "no-module-state": {
    advice:
      "A module-level `let` is shared by every project, session and test in the process. Keep the state in the object, store or ref that owns it.",
    matches(node) {
      return (
        ts.isVariableDeclaration(node) &&
        ts.isVariableDeclarationList(node.parent) &&
        (node.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Let &&
        ts.isVariableStatement(node.parent.parent) &&
        ts.isSourceFile(node.parent.parent.parent)
      );
    },
  },
};

/** Tests and stories cast and stub on purpose; generated code is not ours. */
export function inScope(file) {
  return (
    /^(?:apps|packages)\/.+\.tsx?$/u.test(file) &&
    !/\.d\.ts$|\.gen\.ts$|\.(?:test|spec|stories)\.tsx?$/u.test(file) &&
    !/(?:^|\/)(?:_generated|__tests__|scripts)\//u.test(file)
  );
}

/** `line|rule` pairs exempted by a next-line directive that gives a reason. */
function exemptions(sourceFile) {
  const { text, fileName } = sourceFile;
  const exempt = new Set();
  for (const range of commentRanges(text, fileName)) {
    const body = commentBody(text, range);
    if (!/^\s*oxlint-disable-next-line\b/u.test(body)) continue;
    const directive = parseDisableDirective(body);
    if (!directive?.reason) continue;
    const { line } = sourceFile.getLineAndCharacterOfPosition(range.end);
    for (const rule of directive.rules) exempt.add(`${line + 1}|${rule}`);
  }
  return exempt;
}

export function findHits(content, file = "source.tsx") {
  const sourceFile = ts.createSourceFile(
    file,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const exempt = exemptions(sourceFile);
  const lines = content.split("\n");
  const hits = [];
  function visit(node) {
    for (const [rule, { matches }] of Object.entries(RULES)) {
      if (!matches(node)) continue;
      const { line } = sourceFile.getLineAndCharacterOfPosition(
        node.getStart(sourceFile),
      );
      if (exempt.has(`${line}|dashframe/${rule}`)) continue;
      hits.push({ rule, line: line + 1, text: lines[line].trim() });
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return hits;
}

/**
 * Rules `after` has more hits of than `before`, with the lines to look at.
 * Each rule is held on its own, so removing a cast does not pay for a swallowed error.
 * A line that only moved is not reported as new.
 */
export function newHits(before, after) {
  return Object.keys(RULES).flatMap((rule) => {
    const then = before.filter((hit) => hit.rule === rule);
    const now = after.filter((hit) => hit.rule === rule);
    if (now.length <= then.length) return [];
    const known = then.map((hit) => hit.text);
    const added = now.filter((hit) => {
      const index = known.indexOf(hit.text);
      if (index !== -1) known.splice(index, 1);
      return index === -1;
    });
    return [{ rule, before: then.length, after: now.length, hits: added }];
  });
}

function git(root, ...args) {
  return gitWith({}, root, ...args);
}

function gitWith(env, root, ...args) {
  const run = spawnSync("git", args, {
    cwd: root,
    env: { ...process.env, ...env },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.error) throw run.error;
  return { ok: run.status === 0, stdout: run.stdout };
}

function mergeBase(root, ref) {
  // CI sets GITHUB_BASE_REF on pull requests; a stacked PR's base is not main.
  // To check a stacked branch locally as its PR will, set it or pass the ref.
  // After a merge, origin/main is HEAD itself, so main compares with the commit
  // before (each pull request is squashed into one).
  const target =
    ref ??
    (process.env.GITHUB_EVENT_NAME === "push"
      ? "HEAD^"
      : `origin/${process.env.GITHUB_BASE_REF || "main"}`);
  const result = git(root, "merge-base", "HEAD", target);
  return result.ok ? { target, base: result.stdout.trim() } : { target };
}

/**
 * Files added, changed or renamed since `base`, committed or not. The working
 * tree is staged into a scratch index, so git also pairs a rename that was not
 * staged yet; the real index is left alone.
 */
function changedFiles(root, base) {
  const scratch = mkdtempSync(join(tmpdir(), "code-patterns-"));
  const env = { GIT_INDEX_FILE: join(scratch, "index") };
  let diff;
  try {
    const staged =
      gitWith(env, root, "read-tree", "HEAD").ok &&
      gitWith(env, root, "add", "--all", "--", "apps", "packages").ok;
    if (!staged) throw new Error("could not read the working tree with git");
    diff = gitWith(
      env,
      root,
      "diff",
      "--cached",
      "-z",
      "--name-status",
      "-M",
      "--diff-filter=AMR",
      base,
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  if (!diff.ok) throw new Error(`git diff against ${base} failed`);
  const fields = diff.stdout.split("\0");
  const files = [];
  for (let i = 0; fields[i];) {
    const renamed = fields[i].startsWith("R");
    const to = fields[i + (renamed ? 2 : 1)];
    files.push({ from: fields[i] === "A" ? undefined : fields[i + 1], to });
    i += renamed ? 3 : 2;
  }
  return files.filter(({ to }) => inScope(to));
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const { target, base } = mergeBase(root, process.argv[2]);
  if (!base) {
    console.error(
      `check-code-patterns: cannot compare with ${target}; fetch it with its history first.`,
    );
    return 78;
  }

  const files = changedFiles(root, base);
  let failures = 0;
  for (const { from, to } of files) {
    // A test moved into source starts at zero: its hits were never held.
    const held = from && inScope(from);
    const old = held ? git(root, "show", `${base}:${from}`).stdout : "";
    const results = newHits(
      findHits(old, from),
      findHits(readFileSync(join(root, to), "utf8"), to),
    );
    for (const { rule, before, after, hits } of results) {
      failures += 1;
      console.error(`\n${to}: ${rule} went from ${before} to ${after}`);
      for (const hit of hits) console.error(`  ${to}:${hit.line}  ${hit.text}`);
      console.error(`  ${RULES[rule].advice}`);
    }
  }
  if (failures > 0) {
    console.error(
      "\ncheck-code-patterns: FAIL. If one has to stay, put `// oxlint-disable-next-line dashframe/<rule> -- <reason>` on the line above it.",
    );
    return 1;
  }
  console.log(
    `check-code-patterns: OK — ${files.length} changed source file(s) compared with ${target}.`,
  );
  return 0;
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  process.exitCode = main();
}
