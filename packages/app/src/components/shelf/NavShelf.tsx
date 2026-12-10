import { queryStatus } from "@/data/query-status";
import { useArtifactList } from "@/data/artifact-lists";
import { useShellStore } from "@/lib/stores/shell-store";
import { api } from "@dashframe/convex-backend/api";
import { cn } from "@wystack/ui-react";
import { ChevronDownIcon, LayersIcon } from "@wystack/ui-react/icons";
import { useCallback, useState } from "react";
import {
  useDropTarget,
  useRegisteredDropTargets,
  type DragOrigin,
  type DropVerdict,
} from "./drag-context";
import { ShelfChip } from "./ShelfChip";
import { useShelf } from "./shelf-scope";
import {
  partitionForPage,
  resolveShelfItem,
  type ShelfItemState,
  type ShelfLiveLists,
} from "./shelf-model";
import {
  shelfCountLabel,
  shelfItemKey,
  type ShelfItem,
  type ShelfItemRef,
} from "./shelf-store";

/** The shelf as the current page sees it: resolved and split by use. */
export function useShelfView() {
  const { items } = useShelf();
  const targets = useRegisteredDropTargets();
  const needs = (kind: ShelfItem["kind"]) =>
    items.some((item) => item.kind === kind);

  // Each list is subscribed to only while an item of its kind is on the
  // shelf; the subscriptions are shared with the pages that show them.
  const tables = queryStatus(
    useArtifactList({
      query: api.app.listDataTables,
      args: needs("metric") ? {} : "skip",
    }),
  ).data;
  const visualizations = queryStatus(
    useArtifactList({
      query: api.app.listVisualizations,
      args: needs("chart") ? {} : "skip",
    }),
  ).data;

  const lists: ShelfLiveLists = { tables, visualizations };
  const states = new Map<string, ShelfItemState>(
    items.map((item) => [shelfItemKey(item), resolveShelfItem(item, lists)]),
  );
  const { usable, elsewhere } = partitionForPage(items, targets);
  return { items, states, usable, elsewhere };
}

function acceptOntoShelf(_item: ShelfItemRef, from: DragOrigin): DropVerdict {
  return from === "shelf"
    ? { ok: false, reason: "Already on the shelf" }
    : { ok: true, label: "Put on shelf" };
}

/** Makes an element a place to drop things onto the shelf. */
export function useShelfDropTarget(id: string) {
  const { put } = useShelf();
  const onDrop = useCallback((item: ShelfItemRef) => put(item), [put]);
  const target = useDropTarget({
    id,
    role: "shelf",
    accepts: acceptOntoShelf,
    onDrop,
  });
  const offered = target.verdict?.ok === true;
  return { ...target, offered, over: offered && target.isOver };
}

function dropState(offered: boolean, over: boolean) {
  if (over) return "over";
  return offered ? "offered" : undefined;
}

function GroupLabel({ children }: { children: string }) {
  return (
    <p className="px-2 pt-2 pb-0.5 text-[11px] text-neutral-fg-subtle">
      {children}
    </p>
  );
}

function ChipList({
  items,
  states,
  label,
}: {
  items: readonly ShelfItem[];
  states: Map<string, ShelfItemState>;
  label: string;
}) {
  return (
    <ul aria-label={label} className="space-y-px">
      {items.map((item) => {
        const key = shelfItemKey(item);
        return <ShelfChip key={key} item={item} state={states.get(key)!} />;
      })}
    </ul>
  );
}

/**
 * The shelf: a flat block of the nav, set like its footer rows, with a header
 * that collapses it, pinned items above recent ones, and the items no target
 * on this page takes folded into one muted row. The whole block is a drop
 * target, collapsed or not, and a carried item over it is the only moment it
 * lifts: a dashed outline and a light tonal fill. Where it needs a surface
 * (the collapsed flyout), the caller supplies it.
 */
export function ShelfPanel({
  targetId,
  collapsible = true,
  className,
}: {
  /** Distinct per mounted panel: the nav footer and the flyout differ. */
  targetId: string;
  collapsible?: boolean;
  className?: string;
}) {
  const { items, states, usable, elsewhere } = useShelfView();
  const shelfOpen = useShellStore((s) => s.shelfOpen);
  const setShelfOpen = useShellStore((s) => s.setShelfOpen);
  const [showElsewhere, setShowElsewhere] = useState(false);
  const { setNodeRef, offered, over } = useShelfDropTarget(targetId);
  const open = !collapsible || shelfOpen;
  const pinned = usable.filter((item) => item.pinned);
  const recent = usable.filter((item) => !item.pinned);
  const bodyId = `${targetId}-body`;

  return (
    <div
      ref={setNodeRef}
      role="region"
      aria-label="Shelf"
      data-shelf-panel={targetId}
      data-shelf-drop={dropState(offered, over)}
      className={cn(
        "rounded-md text-xs outline-1 outline-offset-2 outline-transparent transition-[outline-color,background-color] duration-150 motion-reduce:transition-none",
        offered &&
          "bg-neutral-fg/[0.035] outline-dashed outline-neutral-border",
        over && "outline-palette-primary",
        className,
      )}
    >
      <HeaderRow
        count={items.length}
        open={open}
        collapsible={collapsible}
        controls={bodyId}
        onToggle={() => setShelfOpen(!shelfOpen)}
      />
      {open && (
        <div id={bodyId} className="max-h-[40vh] overflow-y-auto pt-0.5">
          {items.length === 0 ? (
            <div
              className={cn(
                "mt-0.5 flex h-7 items-center rounded-md border border-dashed px-2 text-neutral-fg-subtle transition-colors duration-150 motion-reduce:transition-none",
                // An fg-relative hairline keeps the same contrast in both
                // themes (neutral-border all but vanishes on the light canvas).
                over
                  ? "border-palette-primary text-neutral-fg"
                  : "border-neutral-fg/[0.14]",
              )}
            >
              Drop here to keep
            </div>
          ) : (
            <>
              {pinned.length > 0 && (
                <>
                  <GroupLabel>Pinned</GroupLabel>
                  <ChipList items={pinned} states={states} label="Pinned" />
                </>
              )}
              {recent.length > 0 && (
                <>
                  <GroupLabel>Recent</GroupLabel>
                  <ChipList items={recent} states={states} label="Recent" />
                </>
              )}
              {elsewhere.length > 0 && (
                <ElsewhereRow
                  items={elsewhere}
                  states={states}
                  expanded={showElsewhere}
                  onToggle={() => setShowElsewhere((value) => !value)}
                  controls={`${targetId}-elsewhere`}
                />
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function HeaderRow({
  count,
  open,
  collapsible,
  controls,
  onToggle,
}: {
  count: number;
  open: boolean;
  collapsible: boolean;
  controls: string;
  onToggle: () => void;
}) {
  const content = (
    <>
      <LayersIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="tabular-nums">
        {count > 0 ? `Shelf · ${count}` : "Shelf"}
      </span>
    </>
  );
  if (!collapsible) {
    return (
      <div className="flex h-7 items-center gap-2 px-2 text-neutral-fg">
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      aria-label={shelfCountLabel(count)}
      onClick={onToggle}
      className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-neutral-fg-subtle transition-colors motion-reduce:transition-none hover:bg-neutral-fg/[0.035] hover:text-neutral-fg focus-visible:ring-2 focus-visible:ring-neutral-ring focus-visible:outline-none"
    >
      {content}
      <ChevronDownIcon
        aria-hidden
        className={cn(
          "ml-auto h-3.5 w-3.5 transition-transform duration-150 motion-reduce:transition-none",
          !open && "-rotate-90",
        )}
      />
    </button>
  );
}

function ElsewhereRow({
  items,
  states,
  expanded,
  onToggle,
  controls,
}: {
  items: readonly ShelfItem[];
  states: Map<string, ShelfItemState>;
  expanded: boolean;
  onToggle: () => void;
  controls: string;
}) {
  return (
    <div className="pt-1">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={controls}
        onClick={onToggle}
        className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[11px] text-neutral-fg-subtle transition-colors motion-reduce:transition-none hover:bg-neutral-fg/[0.035] hover:text-neutral-fg focus-visible:ring-2 focus-visible:ring-neutral-ring focus-visible:outline-none"
      >
        <span>Not for this page · {items.length}</span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "ml-auto h-3 w-3 transition-transform duration-150 motion-reduce:transition-none",
            !expanded && "-rotate-90",
          )}
        />
      </button>
      {expanded && (
        <div id={controls} className="opacity-70">
          <ChipList items={items} states={states} label="Not for this page" />
        </div>
      )}
    </div>
  );
}
