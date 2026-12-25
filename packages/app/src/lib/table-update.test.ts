import type { DataTable, Field } from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";
import { planTableUpdate, tableForUpdate } from "./table-update";

const field = (name: string, type: Field["type"] = "string"): Field => ({
  id: `id-${name}`,
  tableId: "table",
  name,
  columnName: name,
  type,
  sensitivity: "cleared",
});

describe("planTableUpdate", () => {
  it("warns about a readable column whose new values need another look", () => {
    const names = ["region", "contact", "city", "code"];
    const [number, date] = ["number", "date"] as const;
    const table: DataTable = {
      id: "table",
      dataSourceId: "source",
      name: "orders",
      table: "orders.csv",
      metrics: [],
      createdAt: 0,
      fields: [
        ...names.map((name) => field(name)),
        field("phone", number),
        field("amount", number),
        field("day", date),
        field("blank", number),
        field("gone"),
      ],
    };
    const plan = planTableUpdate(
      table,
      {
        rowCount: 2,
        fields: [
          field("region"),
          field("contact"),
          field("city"),
          field("code", "number"),
          field("phone", number),
          field("amount", number),
          field("day", date),
          field("blank", number),
          field("extra"),
        ],
        columnValues: {
          region: ["West", "East"],
          contact: ["ann@example.com", "bo@example.com"],
          city: ["Oslo", "Rome"],
          code: [1, 2],
          phone: [4155550101, 4155550102],
          amount: [12, 31],
          blank: [4],
          day: [Date.UTC(2026, 6, 1)],
        },
      },
      {
        rowCount: 2,
        rows: [
          {
            region: "East",
            contact: "yes",
            city: "Paris",
            code: "A1",
            phone: 7,
            amount: 10,
            day: Date.UTC(2026, 5, 1),
          },
          { amount: 30, phone: null },
        ],
      },
    );

    expect(
      plan.readable.map(({ field: { name }, warning }) => [name, warning]),
    ).toEqual([
      ["region", undefined],
      ["contact", "Likely sensitive. Values look like email addresses."],
      ["city", "None of the earlier values are in the file."],
      ["code", "Was string, now number."],
      ["phone", "The values are in a different range than before."],
      ["amount", undefined],
      ["day", undefined],
      ["blank", "No earlier values to compare with."],
    ]);
    expect(plan).toMatchObject({ missing: ["gone"], added: ["extra"] });
  });
});

describe("tableForUpdate", () => {
  it("finds a table's sheet in a workbook with another name", () => {
    const sheet = (name: string) => ({
      name: `July - ${name}`,
      sheet: name,
      parse: () => Promise.reject(new Error("not read")),
    });
    const table: DataTable = {
      id: "table",
      dataSourceId: "source",
      name: "June - Orders",
      table: "June.xlsx",
      fields: [],
      metrics: [],
      createdAt: 0,
    };
    const sheets = [sheet("Costs"), sheet("Orders")];
    expect(tableForUpdate(sheets, table)).toBe(sheets[1]);
    expect(() => tableForUpdate(sheets, { ...table, name: "Mine" })).toThrow(
      "none is named",
    );
  });
});
