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
});
