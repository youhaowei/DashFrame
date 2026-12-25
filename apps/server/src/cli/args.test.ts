import { describe, expect, it } from "vite-plus/test";
import { isServe, parseToolArgs, type JsonSchemaLike } from "./args";
import { chooseEndpoint } from "./endpoint";
import { takeGlobalOptions } from "./run";

const SCHEMA: JsonSchemaLike = {
  properties: {
    tableId: { type: "string" },
    kind: { anyOf: [{ const: "insight" }, { const: "dataTable" }] },
    limit: { type: "integer" },
    exact: { type: "boolean" },
    fieldIds: { type: "array", items: { type: "string" } },
    encoding: { type: "object" },
  },
  required: ["tableId", "kind"],
};

describe("parseToolArgs", () => {
  it.each<[string, string[], Record<string, unknown>]>([
    [
      "bare values fill required arguments no flag set",
      ["insight", "--table-id", "t1"],
      { tableId: "t1", kind: "insight" },
    ],
    [
      "a string stays a string when it looks like a number",
      ["123", "insight", "--limit=5"],
      { tableId: "123", kind: "insight", limit: 5 },
    ],
    [
      "list flags repeat or take JSON",
      ["t1", "insight", "--field-ids", "a", "--field-ids", '["b","c"]'],
      { tableId: "t1", kind: "insight", fieldIds: ["a", "b", "c"] },
    ],
    [
      "a switch does not swallow the next value",
      ["--exact", "t1", "insight", "--encoding", '{"x":"field:1"}'],
      {
        tableId: "t1",
        kind: "insight",
        exact: true,
        encoding: { x: "field:1" },
      },
    ],
  ])("%s", (_rule, args, expected) => {
    expect(parseToolArgs(SCHEMA, args)).toEqual(expected);
  });

  it("lets flags override --input", () => {
    expect(
      parseToolArgs(SCHEMA, ["--limit", "2", "--field-ids", "b"], {
        tableId: "t1",
        kind: "insight",
        limit: 9,
        fieldIds: ["a"],
      }),
    ).toEqual({ tableId: "t1", kind: "insight", limit: 2, fieldIds: ["b"] });
  });

  it.each([
    [["t1"], "Missing --kind"],
    [["t1", "insight", "extra"], 'Unexpected value "extra"'],
    [["t1", "insight", "--limti", "5"], "Unknown option --limti"],
    [["t1", "insight", "--limit", "--exact"], "--limit needs a value"],
    [["t1", "insight", "--limit", "five"], "--limit must be a number"],
    [["t1", "insight", "--encoding", "{x"], "--encoding must be valid JSON"],
    [["t1", "insight", "--kind", "a", "--kind", "b"], "given twice"],
  ])("refuses %j", (args, message) => {
    expect(() => parseToolArgs(SCHEMA, args)).toThrow(message);
  });
});

it.each<[string, boolean]>([
  ["--token t", true],
  ["--token t --port 4000", true],
  ["--token t list-data-sources", false],
  ["--token=t --text list-data-sources", false],
  ["--project /sales --port 4000", true],
  ["--project /sales list-data-sources", false],
])("routes `dashframe %s` to the server: %s", (line, expected) => {
  expect(isServe(line.split(" "))).toBe(expected);
});

it.each([
  ["request-column-review --reason -h", false],
  ["request-column-review --reason=--help", false],
  ["review --print -h", true],
])("reads `dashframe %s` as asking for help: %s", (line, help) => {
  expect(takeGlobalOptions(line.split(" ")).options.help).toBe(help);
});

it("does not guess between two open projects", () => {
  const sales = { url: "http://127.0.0.1:1", pid: 1, project: "/sales" };
  const hr = { url: "http://127.0.0.1:2", pid: 2, project: "/hr" };
  expect(chooseEndpoint([])).toBeUndefined();
  expect(chooseEndpoint([sales])).toBe(sales);
  expect(chooseEndpoint([sales, hr], "/hr")).toBe(hr);
  expect(() => chooseEndpoint([sales, hr])).toThrow("--project");
  expect(() => chooseEndpoint([sales], "/hr")).toThrow("No running server");
  expect(() => chooseEndpoint([hr, { ...hr, pid: 3 }], "/hr")).toThrow("--url");
});
