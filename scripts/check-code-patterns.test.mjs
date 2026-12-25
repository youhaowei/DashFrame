import assert from "node:assert/strict";
import { test } from "node:test";
import { findHits, inScope, newHits } from "./check-code-patterns.mjs";

const rules = (content) => findHits(content).map(({ rule }) => rule);

test("finds each pattern and leaves its accepted forms alone", () => {
  const cases = [
    ["const a = b as Row;", ["no-type-assertion"]],
    ["const a = b as unknown as Row;", ["no-type-assertion"]],
    ["use(row!);", ["no-type-assertion"]],
    ["const a = [1] as const; const b = {} satisfies Row; use(a[0]!);", []],
    ["load().catch(() => {});", ["no-swallowed-error"]],
    ["load().catch(() => undefined);", ["no-swallowed-error"]],
    ["load().catch(() => (null));", ["no-swallowed-error"]],
    ["load().catch((error) => report(error)); load().catch(report);", []],
    ["load().catch((error) => void report(error));", []],
    ["load().catch(() => void 0);", ["no-swallowed-error"]],
    ["let open = 0;", ["no-module-state"]],
    ["export let open = 0;", ["no-module-state"]],
    [
      "const a = 1; function f() { let b = 2; for (let i of c) use(b, i); }",
      [],
    ],
  ];
  for (const [content, expected] of cases) {
    assert.deepEqual(rules(content), expected, content);
  }
});

test("only a named directive with a reason exempts the next line", () => {
  const line = "const a = b as Row;";
  const directive = "oxlint-disable-next-line dashframe/no-type-assertion";
  assert.deepEqual(rules(`// ${directive} -- parsed above\n${line}`), []);
  assert.deepEqual(rules(`f({/* ${directive} -- parsed above */\n${line}`), []);
  assert.equal(rules(`f("// ${directive} -- text");\n${line}`).length, 1);
  assert.equal(rules(`// ${directive}\n${line}`).length, 1);
  assert.equal(rules(`// ${directive} -- parsed above\n\n${line}`).length, 1);
  assert.equal(
    rules(`// oxlint-disable-next-line no-var -- old\n${line}`).length,
    1,
  );
});

test("holds each rule on its own and reports only the added line", () => {
  const before = findHits("const a = x as Row;\nload().catch(() => {});");
  assert.deepEqual(newHits(before, findHits("\n\nconst a = x as Row;")), []);
  const after = findHits("const b = y as Row;\nconst a = x as Row;");
  assert.deepEqual(newHits(before, after), [
    {
      rule: "no-type-assertion",
      before: 1,
      after: 2,
      hits: [
        { rule: "no-type-assertion", line: 1, text: "const b = y as Row;" },
      ],
    },
  ]);
});

test("skips tests, stories and generated files", () => {
  assert.equal(inScope("packages/app/src/data/host.ts"), true);
  for (const file of [
    "packages/app/src/data/host.test.ts",
    "packages/ui/src/Chip.stories.tsx",
    "packages/convex-backend/convex/_generated/api.ts",
    "apps/web/src/routeTree.gen.ts",
    "scripts/run-checks.mjs",
  ]) {
    assert.equal(inScope(file), false, file);
  }
});
