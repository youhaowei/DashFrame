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
