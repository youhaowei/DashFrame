import { describe, expect, it } from "vite-plus/test";
import { arrangeByKeyboard } from "./keyboard-arrange";

// Two half-width tiles side by side over a full-width tile.
const layout = [
  { i: "a", x: 0, y: 0, w: 6, h: 4, minW: 2, minH: 2 },
  { i: "b", x: 6, y: 0, w: 6, h: 4, minW: 2, minH: 2 },
  { i: "c", x: 0, y: 4, w: 12, h: 2, minW: 2, minH: 2 },
];
const at = (result: ReturnType<typeof arrangeByKeyboard>) =>
  Object.fromEntries(
    (result ?? []).map(({ i, x, y, w, h }) => [i, [x, y, w, h]]),
  );

describe("arrangeByKeyboard", () => {
  it("moves a tile down past the tile below instead of snapping back", () => {
    expect(at(arrangeByKeyboard(layout, "a", "ArrowDown", false, 12))).toEqual({
      // The full-width tile cannot rise past "b", so "a" lands under it.
      a: [0, 6, 6, 4],
      b: [6, 0, 6, 4],
      c: [0, 4, 12, 2],
    });
  });

  it("moves sideways by one column and pushes a tile it lands on", () => {
    const result = at(arrangeByKeyboard(layout, "a", "ArrowRight", false, 12));
    expect(result.a).toEqual([1, 0, 6, 4]);
    expect(result.b![1]).toBeGreaterThanOrEqual(4);
  });

  it("resizes with the grid's compaction and stops at edges and minimums", () => {
    const wider = at(arrangeByKeyboard(layout, "a", "ArrowRight", true, 12));
    expect(wider.a).toEqual([0, 0, 7, 4]);
    expect(wider.b![1]).toBeGreaterThanOrEqual(4);
    expect(arrangeByKeyboard(layout, "a", "ArrowLeft", false, 12)).toBeNull();
    expect(arrangeByKeyboard(layout, "b", "ArrowRight", false, 12)).toBeNull();
    const small = [{ i: "s", x: 0, y: 0, w: 2, h: 2, minW: 2, minH: 2 }];
    expect(arrangeByKeyboard(small, "s", "ArrowUp", true, 12)).toBeNull();
  });
});
