import { describe, expect, it } from "vite-plus/test";
import { tileProvenance } from "./tile-provenance";

describe("tileProvenance", () => {
  it.each([
    ["Revenue by channel", "Revenue by channel", "orders", null],
    ["Revenue by channel · 2025", "revenue by channel", "orders", null],
    ["Revenue by channel", "orders (2)", "orders", null],
    ["Revenue by channel", "orders", "orders", null],
    ["Revenue by channel", "Q3 pipeline", "orders", "Q3 pipeline"],
    ["Revenue by channel", "orders (2)", undefined, "orders (2)"],
    ["Revenue by channel", undefined, "orders", null],
    ["Revenue by product", "Revenue  by product", "orders", null],
    ["Customers", "US", "orders", "US"],
    ["Revenue (US)", "US", "orders", null],
  ])("titles %s from %s (source %s) → %s", (title, insight, source, shown) => {
    expect(tileProvenance(title, insight, source)).toBe(shown);
  });
});
