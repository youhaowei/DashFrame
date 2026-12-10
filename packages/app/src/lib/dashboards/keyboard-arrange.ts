import ReactGridLayout, { type Layout } from "react-grid-layout";

/** The layout helpers react-grid-layout runs for a drag or resize. */
interface GridUtils {
  cloneLayout(layout: Layout[]): Layout[];
  getLayoutItem(layout: Layout[], id: string): Layout | undefined;
  moveElement(
    layout: Layout[],
    item: Layout,
    x: number,
    y: number,
    isUserAction: boolean,
    preventCollision: boolean,
    compactType: "vertical",
    cols: number,
    allowOverlap: boolean,
  ): Layout[];
  compact(layout: Layout[], compactType: "vertical", cols: number): Layout[];
}

// The package attaches its helpers to the default export; the type
// declarations do not describe them.
const gridUtils = () =>
  (ReactGridLayout as unknown as { utils: GridUtils }).utils;

export type ArrangeKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";

export const ARRANGE_KEYS: readonly string[] = [
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
];

const signature = (layout: Layout[]) =>
  JSON.stringify(
    layout
      .map(({ i, x, y, w, h }) => [i, x, y, w, h] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );

const STEPS: Record<ArrangeKey, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * Apply `step` multiples of the key's direction to the tile in `next`.
 * False when that would cross an edge or go under the tile's minimum size.
 */
function applyStep(
  next: Layout[],
  item: Layout,
  [dx, dy]: readonly [number, number],
  resize: boolean,
  cols: number,
): boolean {
  if (resize) {
    const w = item.w + dx;
    const h = item.h + dy;
    if (w < (item.minW ?? 1) || h < (item.minH ?? 1) || item.x + w > cols)
      return false;
    item.w = w;
    item.h = h;
    return true;
  }
  const x = item.x + dx;
  const y = item.y + dy;
  if (x < 0 || y < 0 || x + item.w > cols) return false;
  gridUtils().moveElement(
    next,
    item,
    x,
    y,
    true,
    false,
    "vertical",
    cols,
    false,
  );
  return true;
}

/**
 * Move a tile one step with the arrow keys, or resize it with Shift, the way
 * a drag would: react-grid-layout's own move, then the grid's vertical
 * compaction. A step the compaction would undo (down into empty space below)
 * keeps going until the layout changes, so ArrowDown passes the tile below.
 * Returns null when the tile is at an edge or its minimum size.
 */
export function arrangeByKeyboard(
  layout: readonly Layout[],
  id: string,
  key: ArrangeKey,
  resize: boolean,
  cols: number,
): Layout[] | null {
  const { cloneLayout, getLayoutItem, compact } = gridUtils();
  const current = compact(cloneLayout([...layout]), "vertical", cols);
  const before = signature(current);
  const [dx, dy] = STEPS[key];
  const bottom = current.reduce(
    (max, item) => Math.max(max, item.y + item.h),
    0,
  );
  for (let step = 1; step <= bottom + 1; step++) {
    const next = cloneLayout(current);
    const item = getLayoutItem(next, id);
    if (!item || !applyStep(next, item, [dx * step, dy * step], resize, cols))
      return null;
    const result = compact(next, "vertical", cols);
    if (signature(result) !== before) return result;
  }
  return null;
}
