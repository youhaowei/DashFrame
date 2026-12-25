import { expect, it } from "vite-plus/test";
import type { ChartEncoding } from "@dashframe/types";
import { tipGroups } from "./chart-tooltip";

const JAN = new Date("2025-01-01");
const SEP = new Date("2025-09-01");
const columns = {
  x: [JAN, SEP, SEP, SEP, SEP],
  y: [5, 10, 30, 20, null],
  color: ["Online", "Online", "Direct", "Online", "Retail"],
};
const tips = (type: "line" | "barY", encoding: Partial<ChartEncoding> = {}) =>
  tipGroups(
    type,
    { length: 5, columns },
    {
      tableName: "t",
      encoding: { x: "x", y: "y", color: "color", ...encoding },
      measureFormats: { y: { style: "currency", decimals: 0 } },
    },
  ).map(({ title, lines }) => [
    title,
    ...lines.map(({ label, text }) => `${label} ${text}`),
  ]);

it("lists a month's lines from high to low, without missing values", () => {
  expect(tips("line")).toEqual([
    ["Jan 2025", "Online $5"],
    ["Sep 2025", "Direct $30", "Online $20", "Online $10"],
  ]);
});

it("adds up rows of one bar segment and lists them in stack order", () => {
  expect(tips("barY")[1]).toEqual(["Sep 2025", "Direct $30", "Online $30"]);
  expect(tips("barY", { seriesOrder: ["Online"] })[1]).toEqual([
    "Sep 2025",
    "Online $30",
    "Direct $30",
  ]);
});

it("keeps the bar of a missing category", () => {
  const data = { length: 3, columns: { x: ["A", null, "C"], y: [1, 2, 3] } };
  const config = { tableName: "t", encoding: { x: "x", y: "y" } };
  const titles = (type: "barY" | "line") =>
    tipGroups(type, data, config).map(({ title }) => title);
  expect(titles("barY")).toEqual(["A", "No value", "C"]);
  expect(titles("line")).toEqual(["A", "C"]);
});

it("lists a stack's series in the order they are drawn", () => {
  const labels = (color: unknown[]) =>
    tipGroups(
      "barY",
      { length: 3, columns: { x: ["A", "A", "A"], y: [1, 2, 3], color } },
      { tableName: "t", encoding: { x: "x", y: "y", color: "color" } },
    )[0]!.lines.map(({ label }) => label);
  expect(labels([null, "Zebra", "Ant"])).toEqual(["Ant", "Zebra", "No value"]);
  expect(labels([10, 2, 1])).toEqual(["1", "2", "10"]);
});
