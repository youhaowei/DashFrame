import { tableFromIPC } from "apache-arrow";
import { describe, expect, it } from "vite-plus/test";

import { createArrowIPCBufferFromRows } from "../arrow";

describe("createArrowIPCBufferFromRows", () => {
  it("maps every ColumnType through the shared exhaustive adapter contract", () => {
    const ipc = createArrowIPCBufferFromRows(
      [
        {
          number: 42,
          boolean: true,
          date: Date.UTC(2026, 7, 5),
          string: "value",
          unknown: "fallback",
        },
      ],
      [
        { name: "number", type: "number" },
        { name: "boolean", type: "boolean" },
        { name: "date", type: "date" },
        { name: "string", type: "string" },
        { name: "unknown", type: "unknown" },
      ],
    );

    const table = tableFromIPC(ipc);
    expect(table.schema.fields.map((field) => field.type.toString())).toEqual([
      "Float64",
      "Bool",
      "Timestamp<MILLISECOND>",
      "Utf8",
      "Utf8",
    ]);
  });

  it("keeps every value in place around gaps and characters of any width", () => {
    // More rows than are encoded together, with wide text in one batch only.
    const texts = Array.from({ length: 40_000 }, (_, index) =>
      index % 7 === 0 ? null : `row ${index}`,
    );
    texts[20_001] = "價格 é 🎉";
    texts[20_002] = "";
    // Half an emoji each; stored apart, each half is a replacement character.
    texts[20_005] = "\ud83d";
    texts[20_006] = "\ude00";
    const rows = texts.map((text, index) => ({
      text,
      number: index % 5 === 0 ? undefined : index / 2,
      flag: index % 3 === 0 ? null : index % 2 === 0,
      date: index % 11 === 0 ? null : new Date(index - 9),
    }));
    const table = tableFromIPC(
      createArrowIPCBufferFromRows(rows, [
        { name: "text", type: "string" },
        { name: "number", type: "number" },
        { name: "flag", type: "boolean" },
        { name: "date", type: "date" },
      ]),
    );
    const column = (name: string) => [...table.getChild(name)!];
    expect(column("text")).toEqual(
      texts.map((text) =>
        text === "\ud83d" || text === "\ude00" ? "\ufffd" : text,
      ),
    );
    expect(column("number")).toEqual(rows.map(({ number }) => number ?? null));
    expect(column("flag")).toEqual(rows.map(({ flag }) => flag));
    expect(column("date")).toEqual(
      rows.map(({ date }) => date?.getTime() ?? null),
    );
  });
});
