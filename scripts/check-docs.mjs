#!/usr/bin/env node
// Keeps documentation in the code instead of in Markdown.
//
// A Markdown file that describes code goes stale without anything failing.
// So the set of Markdown files is closed: explain code in a comment beside it,
// or as the message of a check. A new file joins DOCS only when its reader is
// not in the code, such as a user on GitHub or npm, or a person following a
// release step. Relative links in the files that stay must resolve.
//
// Usage: node scripts/check-docs.mjs
// Exit code: 0 = clean, 1 = an unlisted, missing or broken document.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DOCS = new Set([
  ".github/pull_request_template.md",
  "AGENTS.md",
  "CLAUDE.md",
  "DESIGN.md",
  "GLOSSARY.md",
  "PRODUCT.md",
  "README.md",
  "apps/desktop/README.md",
  "apps/server/npm/README.md",
  "docs/hosted-demo-startup.md",
  "docs/query-sandbox-contract.md",
  "docs/release-checklist.md",
  "e2e/web/README.md",
  "packages/app/design/hosted-access/README.md",
  "packages/assistant/README.md",
  "packages/convex-local/README.md",
  "packages/engine-browser/README.md",
  "packages/engine-server/sandbox/README.md",
  "packages/server-core/README.md",
  "samples/README.md",
]);

// Written by the release tooling: pending changesets and changelogs.
const GENERATED = /^\.changeset\/|(?:^|\/)CHANGELOG\.md$/u;
// `](path)` and `[name]: path`, each with or without angle brackets.
const LINK = /(?:\]\(|^\[[^\]]+\]:\s*)<?(?!#|[a-z]+:)([^)<>#\s]+)/gmu;

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const files = execFileSync(
  "git",
  [
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
    "*.md",
    "*.mdx",
  ],
  { cwd: root, encoding: "utf8" },
)
  .split("\0")
  .filter((file) => file && !GENERATED.test(file))
  .filter((file) => existsSync(join(root, file)));

const problems = [];
for (const file of files) {
  if (!DOCS.has(file)) {
    problems.push(
      `${file}: new Markdown file. Put this next to the code it describes, as a comment or a check message.`,
    );
  }
  const content = readFileSync(join(root, file), "utf8");
  for (const [, link] of content.matchAll(LINK)) {
    if (!existsSync(join(root, dirname(file), decodeURI(link)))) {
      problems.push(`${file}: link to ${link}, which does not exist.`);
    }
  }
}
for (const file of DOCS) {
  if (!files.includes(file)) {
    problems.push(`${file}: listed in scripts/check-docs.mjs but missing.`);
  }
}

if (problems.length > 0) {
  console.error(`check-docs: FAIL — ${problems.length} problem(s).`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(`check-docs: OK — ${files.length} documents, all links resolve.`);
