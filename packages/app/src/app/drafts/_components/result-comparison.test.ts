import { describe, expect, it } from "vite-plus/test";
import {
  compareResults,
  comparisonSummary,
  type ResultData,
} from "./result-comparison";

const result = (
  rows: Record<string, unknown>[],
  overrides: Partial<ResultData> = {},
): ResultData => ({
  columns: [
    { id: "product", metric: false },
    { id: "mrr", metric: true },
  ],
  rows,
  complete: true,
  ...overrides,
});

describe("compareResults", () => {
  it("matches rows on their dimensions and keeps the ones that disappear", () => {
    const rows = compareResults(
      result([
        { product: "a", mrr: 10 },
        { product: "b", mrr: 0.3 },
        { product: null, mrr: 5 },
        { product: "large", mrr: 1_000_000_000_000 },
      ]),
      result([
        { product: "c", mrr: 1 },
        { product: "b", mrr: 0.1 + 0.2 },
        { product: "a", mrr: 12 },
        { product: "large", mrr: 1_000_000_000_500 },
      ]),
    )!;

    expect(
      rows.map(({ change, before, after }) => [
        change,
        before?.mrr,
        after?.mrr,
      ]),
    ).toEqual([
      ["added", undefined, 1],
      ["same", 0.3, 0.1 + 0.2],
      ["changed", 10, 12],
      ["changed", 1_000_000_000_000, 1_000_000_000_500],
      ["removed", 5, undefined],
    ]);
    expect(comparisonSummary(rows)).toBe(
      "2 changed, 1 new, 1 gone, 1 unchanged",
    );
  });

  it.each([
    [
      "grouped by another field",
      result([{ channel: "a", mrr: 1 }], {
        columns: [
          { id: "channel", metric: false },
          { id: "mrr", metric: true },
        ],
      }),
    ],
    [
      "grouped by another date interval",
      result([{ product: "a", mrr: 1 }], {
        columns: [
          { id: "product", metric: false, grain: "month" },
          { id: "mrr", metric: true },
        ],
      }),
    ],
    [
      // A row further down would read as gone.
      "loaded only in part",
      result([{ product: "a", mrr: 1 }], { complete: false }),
    ],
    [
      "repeating a group",
      result([
        { product: "a", mrr: 1 },
        { product: "a", mrr: 2 },
      ]),
    ],
  ])("does not match rows of a result %s", (_, after) => {
    expect(
      compareResults(result([{ product: "a", mrr: 1 }]), after),
    ).toBeNull();
  });
});
