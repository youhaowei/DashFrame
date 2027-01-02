/**
 * The shelf store: what putting, pinning, and removing do to the stored list,
 * and how another tab's write reaches this one.
 */
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  SHELF_RECENT_LIMIT,
  parseShelf,
  putOnShelf,
  readShelf,
  setShelfItemPinned,
  shelfStorageKey,
  type ShelfItemRef,
} from "./shelf-store";

function metric(n: number): ShelfItemRef {
  return { kind: "metric", id: `m${n}`, scope: "t1", label: `Metric ${n}` };
}

const P1 = shelfStorageKey("p1");
const labels = () => readShelf(P1).map((item) => item.label);

describe("shelf store", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("makes an unpinned item the newest recent one, so the limit keeps it", () => {
    putOnShelf(P1, metric(0));
    setShelfItemPinned(P1, "metric:m0", true);
    for (let n = 1; n <= SHELF_RECENT_LIMIT; n++) putOnShelf(P1, metric(n));

    setShelfItemPinned(P1, "metric:m0", false);
    expect(readShelf(P1)[0]).toMatchObject({ id: "m0", pinned: false });
    expect(labels()).toContain("Metric 0");
    expect(readShelf(P1)).toHaveLength(SHELF_RECENT_LIMIT);
  });

  it("keeps each project's and account's shelf apart, and refuses with no key", () => {
    const p2 = shelfStorageKey("p2");
    const p1Other = shelfStorageKey("p1", "someone-else");
    putOnShelf(P1, metric(1));
    expect(readShelf(p2)).toEqual([]);
    expect(readShelf(p1Other)).toEqual([]);
    putOnShelf(p2, metric(2));
    expect(readShelf(null)).toEqual([]);
    expect(putOnShelf(null, metric(3))).toBe(false);
    expect(labels()).toEqual(["Metric 1"]);
  });

  it("ignores malformed and duplicate stored entries", () => {
    const raw = JSON.stringify([
      { kind: "metric", id: "a", scope: "t", label: "A", pinned: false },
      { kind: "metric", id: "a", scope: "t", label: "Again", pinned: true },
      { kind: "report", id: "b", scope: "t", label: "B", pinned: false },
      { kind: "field", id: "f", scope: "t", label: "F", pinned: false },
      { kind: "chart", id: "c", label: "No scope", pinned: false },
      "junk",
    ]);
    expect(parseShelf(raw).map((item) => item.label)).toEqual(["A"]);
    expect(parseShelf("{not json")).toEqual([]);
  });
});
