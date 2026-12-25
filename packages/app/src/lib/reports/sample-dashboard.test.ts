import csv from "@dashframe/server/sample-data/orders.csv?raw";
import { describe, expect, it } from "vite-plus/test";
import { AUGUST_NOTE } from "./sample-dashboard";

describe("sample dashboard", () => {
  // The draft's note is fixed text over data a script regenerates; a new user
  // compares it with the chart beside it.
  it("states the figures the sample orders add up to", () => {
    const [header, ...rows] = csv
      .trim()
      .split("\n")
      .map((line) => line.split(","));
    const at = (name: string) => header!.indexOf(name);
    const revenue = (month: string, channel?: string) =>
      rows
        .filter(
          (row) =>
            row[at("order_date")]!.startsWith(month) &&
            (!channel || row[at("channel")] === channel),
        )
        .reduce((sum, row) => sum + Number(row[at("revenue")]), 0);
    const usd = (value: number) =>
      `$${Math.round(value).toLocaleString("en-US")}`;
    const change = (channel?: string) =>
      `from ${usd(revenue("2025-07", channel))} to ${usd(revenue("2025-08", channel))}`;
    const drop = 1 - revenue("2025-08") / revenue("2025-07");

    expect(AUGUST_NOTE).toContain(`fell ${Math.round(drop * 100)}%`);
    expect(AUGUST_NOTE).toContain(change());
    expect(AUGUST_NOTE).toContain(`Paid Search went ${change("Paid Search")}`);
    expect(AUGUST_NOTE).toContain(`Organic Social ${change("Organic Social")}`);
  });
});
