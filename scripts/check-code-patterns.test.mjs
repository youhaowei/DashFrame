import assert from "node:assert/strict";
import { test } from "node:test";
import { findHits } from "./check-code-patterns.mjs";

test("accepts a reported error and ignores a directive inside a string", () => {
  const rules = (content) => findHits(content).map(({ rule }) => rule);
  const catching = (result) => `load().catch((error) => void ${result});`;
  assert.deepEqual(rules(catching("report(error)")), []);
  assert.deepEqual(rules(catching("0")), ["no-swallowed-error"]);

  const directive =
    "// oxlint-disable-next-line dashframe/no-type-assertion -- parsed above";
  const cast = "const a = b as Row;";
  assert.deepEqual(rules(`${directive}\n${cast}`), []);
  assert.deepEqual(rules(`f("${directive}");\n${cast}`), ["no-type-assertion"]);
});
