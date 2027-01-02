import { tableFromIPC } from "apache-arrow";
import { expect, it } from "vite-plus/test";
import { jsonToDataFrame } from "./index";

it("keeps model identifiers and integer strings intact alongside ISO dates", async () => {
  const { fields } = await jsonToDataFrame(
    [
      { model: "claude-opus-5-5", week: "2026-12-07", code: "2026", runs: 187 },
      { model: "gpt-6.3-astra", week: "2026-12-14", code: "2027", runs: 141 },
    ],
    crypto.randomUUID(),
  );
  expect(
    Object.fromEntries(fields.map((field) => [field.name, field.type])),
  ).toEqual({ model: "string", week: "date", code: "string", runs: "number" });
});

it("types a column from all its values and keeps the ones that disagree", async () => {
  const { arrowBuffer, fields } = await jsonToDataFrame(
    [
      {
        amount: 12,
        paid: true,
        due: "2026-01-02",
        code: 7,
        fee: 1.5,
        at: "",
        none: null,
      },
      {
        amount: "N/A",
        paid: "maybe",
        due: "pending",
        code: "A7",
        fee: "",
        at: " 2026-01-02T00:00:00Z ",
      },
      { amount: "1,200", paid: false, due: "2026-01-04", code: 8, fee: null },
    ],
    crypto.randomUUID(),
  );
  const table = tableFromIPC(arrowBuffer);
  expect(
    Object.fromEntries(
      fields.map(({ name, type }) => [
        name,
        [type, ...(table.getChild(name)?.toJSON() ?? [])],
      ]),
    ),
  ).toEqual({
    amount: ["string", "12", "N/A", "1,200"],
    paid: ["string", "true", "maybe", "false"],
    due: ["string", "2026-01-02", "pending", "2026-01-04"],
    code: ["string", "7", "A7", "8"],
    fee: ["number", 1.5, null, null],
    at: ["date", null, Date.UTC(2026, 0, 2), null],
    none: ["unknown", null, null, null],
  });
});

it("keeps columns named like built-in object members", async () => {
  const { arrowBuffer } = await jsonToDataFrame(
    JSON.parse('[{ "__proto__": "a", "constructor": "b" }, { "id": "c" }]'),
    crypto.randomUUID(),
  );
  const table = tableFromIPC(arrowBuffer);
  expect(
    table.schema.fields.map(({ name }, index) => [
      name,
      table.getChildAt(index)?.toJSON(),
    ]),
  ).toEqual([
    ["__proto__", ["a", null]],
    ["constructor", ["b", null]],
    ["id", [null, "c"]],
  ]);
});
