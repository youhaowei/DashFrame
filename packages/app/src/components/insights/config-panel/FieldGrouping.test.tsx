import { describe, expect, it } from "vite-plus/test";
import { withFieldGrouping } from "./FieldsSection";

describe("withFieldGrouping", () => {
  it("clears only this field's grain, pivot and ranking", () => {
    expect(
      withFieldGrouping(
        {
          dateGrains: { date: "month", other: "year" },
          pivotFields: ["date"],
          topN: {
            fieldId: "date",
            measureId: "orders",
            count: 3,
            direction: "asc",
          },
        },
        "date",
        { pivot: false },
      ),
    ).toEqual({ dateGrains: { other: "year" }, pivotFields: [] });
  });
});
