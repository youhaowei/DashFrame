import { isRecord } from "@/components/preview-diff/readable-values";
import type {
  DashboardControl,
  DashboardItem,
  PreviewDirectNode,
} from "@dashframe/types";

function isDashboardItem(value: unknown): value is DashboardItem {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    (value.type === "visualization" || value.type === "markdown") &&
    [value.x, value.y, value.width, value.height].every(
      (size) => typeof size === "number",
    )
  );
}

function isControl(value: unknown): value is DashboardControl {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.field === "string" &&
    Array.isArray(value.boundInstances)
  );
}

/** The tiles in a dashboard's stored or proposed definition. */
export function dashboardItems(value: unknown): DashboardItem[] {
  return Array.isArray(value) ? value.filter(isDashboardItem) : [];
}

export type TileMark = "New" | "Moved" | "Changed";

export interface LaidOutTile {
  item: DashboardItem;
  /** How the draft changes the tile; null when it stays as it is. */
  mark: TileMark | null;
}

function markOf(
  prior: DashboardItem | undefined,
  item: DashboardItem,
): TileMark | null {
  if (!prior) return "New";
  const contents = ({ x, y, width, height, ...rest }: DashboardItem) =>
    JSON.stringify(
      Object.entries(rest).toSorted(([a], [b]) => (a < b ? -1 : 1)),
    );
  if (contents(prior) !== contents(item)) return "Changed";
  const place = ({ x, y, width, height }: DashboardItem) =>
    [x, y, width, height].join();
  return place(prior) === place(item) ? null : "Moved";
}

/**
 * Every tile where it will sit once the draft is published. Null when the
 * draft leaves the tiles alone or removes them all, so there is no layout to
 * show. On a new dashboard every tile is new, so none is marked.
 */
export function proposedLayout(node: PreviewDirectNode): LaidOutTile[] | null {
  const items = dashboardItems(node.proposedDefinition.items);
  if (items.length === 0) return null;
  const before = new Map(
    dashboardItems(node.before?.items ?? node.before?.layout).map((item) => [
      item.id,
      item,
    ]),
  );
  return items.map((item) => ({
    item,
    mark: node.change === "create" ? null : markOf(before.get(item.id), item),
  }));
}

/** The dashboard's filters as the draft leaves them. */
export function proposedControls(node: PreviewDirectNode): DashboardControl[] {
  const controls =
    "controls" in node.proposedDefinition
      ? node.proposedDefinition.controls
      : node.before?.controls;
  return Array.isArray(controls) ? controls.filter(isControl) : [];
}
