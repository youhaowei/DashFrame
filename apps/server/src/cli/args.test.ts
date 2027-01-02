import { expect, it } from "vite-plus/test";
import { isServe } from "./args";
import { chooseEndpoint } from "./endpoint";
import { takeGlobalOptions } from "./run";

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
