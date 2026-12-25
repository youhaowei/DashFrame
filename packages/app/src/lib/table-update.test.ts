import type { DataTable, Field } from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";
import { planTableUpdate } from "./table-update";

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
    const table: DataTable = {
      id: "table",
      dataSourceId: "source",
      name: "orders",
      table: "orders.csv",
      metrics: [],
      createdAt: 0,
      fields: [...names.map((name) => field(name)), field("gone")],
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
          field("extra"),
        ],
        columnValues: {
          region: ["West", "East"],
          contact: ["ann@example.com", "bo@example.com"],
          city: ["Oslo", "Rome"],
          code: [1, 2],
        },
      },
      {
        rowCount: 1,
        rows: [{ region: "East", contact: "yes", city: "Paris", code: "A1" }],
      },
    );

    expect(
      plan.readable.map(({ field: { name }, warning }) => [name, warning]),
    ).toEqual([
      ["region", undefined],
      ["contact", "Likely sensitive. Values look like email addresses."],
      ["city", "None of the earlier values are in the file."],
      ["code", "Was string, now number."],
    ]);
    expect(plan).toMatchObject({ missing: ["gone"], added: ["extra"] });
  });
});
