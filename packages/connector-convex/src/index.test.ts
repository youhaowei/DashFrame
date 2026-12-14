import { it, expect } from "vite-plus/test";
import { tableFromIPC } from "apache-arrow";
import { inspectRows, project, firstResult } from "./index";

const query = {
  url: "http://127.0.0.1:35892",
  path: "datasets:rows",
  args: { name: "weekly" },
};
it("projects reviewed fields before Arrow and metadata, retaining nulls and primitive types", () => {
  const snapshot = inspectRows([
    { name: "claude-opus-5-5", count: 2, ok: true, secret: "hidden" },
    { name: null, count: 0, ok: false },
  ]);
  const columns = snapshot.columns
    .slice(0, 3)
    .map(({ name, type }) => ({ name, type }));
  const frame = project(snapshot, columns, "table");
  const table = tableFromIPC(frame.arrowBuffer);
  expect(table.toArray().map((row) => row.toJSON())).toEqual([
    { name: "claude-opus-5-5", count: 2, ok: true },
    { name: null, count: 0, ok: false },
  ]);
  expect(JSON.stringify(frame.fields)).not.toContain("secret");
  const next = inspectRows([
    { count: 1, secret: { hidden: true }, newField: "ignored", other: [1] },
  ]);
  expect(next.columns.map((c) => c.name)).toEqual(["count", "newField"]);
  expect(() =>
    project(inspectRows([{ count: 1 }, { count: {} }]), columns, "table"),
  ).toThrow();
  expect(() => inspectRows([{ "bad\0field": {} }])).toThrow();
  expect(next.signature).not.toBe(snapshot.signature);
  expect(
    tableFromIPC(project(next, columns, "table").arrowBuffer)
      .get(0)
      ?.toJSON(),
  ).toEqual({ name: null, count: 1, ok: null });
  expect(() =>
    project(inspectRows([{ count: "oops" }]), columns, "table"),
  ).toThrow();
  expect(
    tableFromIPC(project(inspectRows([]), columns, "table").arrowBuffer)
      .numRows,
  ).toBe(0);
});
it("blocks private destinations outside the exact allowed port", async () => {
  await expect(
    firstResult(
      query,
      new Set(["127.0.0.1:443"]),
      new AbortController().signal,
    ),
  ).rejects.toThrow(/private/);
});

it("infers nullable ISO weeks as timestamps only when all values parse", () => {
  const rows = [
    { week: null, model: "claude-opus-5-5" },
    { week: "2026-10-26", model: "gpt-6.3-astra" },
  ];
  const snap = inspectRows(rows);
  expect(snap.columns.map((c) => c.type)).toEqual(["date", "string"]);
  const table = tableFromIPC(project(snap, snap.columns, "t").arrowBuffer);
  expect(table.getChild("week")?.type.toString()).toMatch(/Timestamp/);
  expect(table.getChild("week")?.get(0)).toBeNull();
  expect(table.getChild("week")?.get(1)).toEqual(Date.parse("2026-10-26"));
  const mixed = inspectRows([...rows, { week: "2026-02-30" }]);
  expect(mixed.columns[0]?.type).toBe("string");
  expect(() => project(mixed, snap.columns, "t")).toThrow();
});
