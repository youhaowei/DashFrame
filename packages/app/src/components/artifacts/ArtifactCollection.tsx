import { groupHoverAndFocusWithinReveal } from "@dashframe/ui";
import { Link } from "@tanstack/react-router";
import { Input, Toggle } from "@wystack/ui-react";
import {
  ChevronDownIcon,
  GridIcon,
  ListIcon,
  SearchIcon,
} from "@wystack/ui-react/icons";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { PageHeader } from "@/components/shell/PageHeader";
import type { CollectionView } from "@/lib/stores/shell-store";

import type { CollectionGroup } from "./collection-groups";

export type ArtifactCollectionProps = {
  title: ReactNode;
  /** Shown muted beside the title; omit while unknown. */
  count?: number;
  actions?: ReactNode;
  /** Undefined while the collection query is pending. */
  itemCount: number | undefined;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  searchPlaceholder: string;
  searchLabel: string;
  children: ReactNode;
  tools?: ReactNode;
  /** Grid or list; the toggle shows only when both are given. */
  view?: CollectionView;
  onViewChange?: (view: CollectionView) => void;
  /**
   * `panel` (the default) lays flat sub-tone cards on the panel. `gallery`
   * is the reading side of the app: paper cards lifted off a tinted canvas,
   * for collections whose previews are the point (reports).
   */
  surface?: CollectionSurface;
};

export type CollectionSurface = "panel" | "gallery";

const CollectionSurfaceContext = createContext<CollectionSurface>("panel");
const useCollectionSurface = () => useContext(CollectionSurfaceContext);

/** A paper card on the gallery canvas, lifted by elevation, no border box. */
const galleryPaper =
  "rounded-gallery bg-gallery-paper shadow-[var(--shadow-sm)] transition-shadow duration-200 hover:shadow-[var(--shadow-md)] focus-within:shadow-[var(--shadow-md)] motion-reduce:transition-none";

const VIEW_OPTIONS = [
  {
    value: "grid" as const,
    icon: <GridIcon aria-hidden className="h-4 w-4" />,
    ariaLabel: "Grid view",
    tooltip: "Grid view",
  },
  {
    value: "list" as const,
    icon: <ListIcon aria-hidden className="h-4 w-4" />,
    ariaLabel: "List view",
    tooltip: "List view",
  },
];

/**
 * Shared shell for artifact index pages: the shared page header (title,
 * count, search, view toggle, primary action) over the collection, as flat
 * sub-tone cards on the panel or, on a `gallery` surface, paper cards on a
 * tinted canvas.
 */
export function ArtifactCollection({
  title,
  count,
  actions,
  itemCount,
  searchQuery,
  onSearchQueryChange,
  searchPlaceholder,
  searchLabel,
  children,
  tools,
  view,
  onViewChange,
  surface = "panel",
}: ArtifactCollectionProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const previousSearchQueryRef = useRef(searchQuery);
  const hasItemsOrQuery =
    itemCount === undefined || itemCount > 0 || searchQuery.length > 0;
  const showViewToggle =
    view !== undefined && onViewChange !== undefined && !!itemCount;

  useEffect(() => {
    const searchWasCleared =
      previousSearchQueryRef.current.length > 0 && searchQuery.length === 0;
    previousSearchQueryRef.current = searchQuery;

    if (searchWasCleared) {
      if (itemCount === 0) {
        titleRef.current?.focus();
      } else {
        searchInputRef.current?.focus();
      }
    }
  }, [itemCount, searchQuery]);

  return (
    <CollectionSurfaceContext.Provider value={surface}>
      <div
        className={`flex h-full min-h-0 flex-col ${surface === "gallery" ? "bg-gallery-canvas" : ""}`}
      >
        <PageHeader
          title={title}
          titleRef={titleRef}
          // On the canvas the header is part of the gallery, not a bar over it.
          className={surface === "gallery" ? "border-transparent" : undefined}
          meta={
            count === undefined ? undefined : (
              <>
                {count}
                <span className="sr-only"> total</span>
              </>
            )
          }
          tools={
            <>
              {hasItemsOrQuery && (
                <div className="relative order-last w-full sm:order-none sm:w-56">
                  <SearchIcon
                    aria-hidden
                    className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-neutral-fg-subtle"
                  />
                  <Input
                    ref={searchInputRef}
                    size="sm"
                    aria-label={searchLabel}
                    placeholder={searchPlaceholder}
                    value={searchQuery}
                    onChange={(event) =>
                      onSearchQueryChange(event.target.value)
                    }
                    className="h-7 pl-8 text-[13px]"
                  />
                </div>
              )}
              {tools}
              {showViewToggle && (
                <Toggle
                  size="sm"
                  value={view}
                  onValueChange={onViewChange}
                  options={VIEW_OPTIONS}
                />
              )}
            </>
          }
          actions={actions}
        />
        <div
          className={`min-w-0 flex-1 overflow-y-auto ${surface === "gallery" ? "px-4 pt-2 pb-8 sm:px-5" : "px-4 pt-4 pb-6 sm:px-5"}`}
        >
          {children}
        </div>
      </div>
    </CollectionSurfaceContext.Provider>
  );
}

/**
 * A labelled run of tiles or rows within a collection, such as "Needs
 * attention" over "All reports". Its items take heading level 3.
 */
export function ArtifactSection({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  const id = `artifact-section-${title.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="not-first:mt-7">
      <h2
        id={id}
        className="mb-2.5 flex items-baseline gap-2 px-0.5 text-[13px] font-semibold text-neutral-fg"
      >
        {title}
        <span className="text-xs font-normal tabular-nums text-neutral-fg-subtle">
          {count}
        </span>
      </h2>
      {children}
    </section>
  );
}

export function ArtifactGrid({
  children,
  compact = false,
}: {
  children: ReactNode;
  /** Compact tiles fit about four across a desktop panel. */
  compact?: boolean;
}) {
  const gallery = useCollectionSurface() === "gallery";
  // Paper cards need a little more room than flat panel tiles.
  const compactColumns = gallery
    ? "grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))]"
    : "grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))]";
  const columns = compact
    ? compactColumns
    : "grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))]";
  return (
    <div className={`grid w-full ${gallery ? "gap-4" : "gap-3"} ${columns}`}>
      {children}
    </div>
  );
}

export function ArtifactEmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-4 py-16 text-center">
      <h2 className="mb-1.5 text-[15px] font-semibold tracking-[-0.01em] text-neutral-fg">
        {title}
      </h2>
      {description && (
        <p className="mb-5 max-w-md text-[13px] leading-5 text-neutral-fg-subtle">
          {description}
        </p>
      )}
      {action}
    </div>
  );
}

export type ArtifactCardProps = {
  to?: string;
  search?: Record<string, string | undefined>;
  name: ReactNode;
  headingLevel?: 2 | 3;
  metadata?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  className?: string;
};

/** Shared content card; menus and confirmation controls stay outside navigation. */
export function ArtifactCard({
  to,
  search,
  name,
  headingLevel = 2,
  metadata,
  icon,
  actions,
  footer,
  className,
}: ArtifactCardProps) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  const content = (
    <>
      {icon && (
        <span
          aria-hidden="true"
          className="flex h-5 w-5 shrink-0 items-center justify-center text-neutral-fg-subtle"
        >
          {icon}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <Heading className="block text-[13px] break-words font-medium text-neutral-fg">
          {name}
        </Heading>
        {metadata && (
          <span className="mt-2 block break-words text-xs text-neutral-fg-subtle">
            {metadata}
          </span>
        )}
      </div>
    </>
  );
  const contentClassName =
    "flex min-h-24 min-w-0 flex-1 items-start gap-2.5 rounded-[var(--inner-radius)] p-3.5 pr-12";

  return (
    <article
      className={`group relative flex min-w-0 flex-col rounded-[var(--inner-radius)] bg-neutral-bg-subtle shadow-[0_0_0_0.5px_var(--neutral-border)] transition-colors duration-150 hover:bg-neutral-bg-muted motion-reduce:transition-none dark:bg-neutral-fg/[0.035] dark:hover:bg-neutral-fg/[0.06] ${className ?? ""}`}
    >
      {to ? (
        <Link
          to={to as never}
          search={search as never}
          className={`${contentClassName} ${focusRing}`}
        >
          {content}
        </Link>
      ) : (
        <div className={contentClassName}>{content}</div>
      )}
      {actions && <div className="absolute top-3 right-3">{actions}</div>}
      {footer && (
        <div className="border-t border-neutral-border-subtle px-3.5 py-2.5">
          {footer}
        </div>
      )}
    </article>
  );
}

/**
 * Actions that appear on hover or focus. With a hovering pointer they take no
 * pointer events until revealed, so an invisible button never catches a click
 * meant for the link beneath. Touch screens never hover: there they stay
 * visible (muted) and tappable.
 */
const revealedActions =
  "pointer-events-none group-focus-within:pointer-events-auto [@media(hover:hover)]:group-hover:pointer-events-auto [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:**:opacity-70";

const focusRing =
  "outline-none focus-visible:ring-2 focus-visible:ring-neutral-ring";

/**
 * Over a media strip the menu button needs the tile's own fill behind it, or
 * it sits on a chart. A pseudo-element carries the fill so it fades with the
 * button and stays out of the touch rule's descendant opacity.
 */
const mediaActionBackdrop =
  "isolate before:absolute before:inset-0 before:-z-10 before:rounded-md before:bg-neutral-bg before:opacity-0 before:shadow-[var(--shadow-sm)] before:transition-opacity before:duration-150 group-hover:before:opacity-100 group-focus-within:before:opacity-100 motion-reduce:before:transition-none dark:before:bg-neutral-bg-subtle [@media(hover:none)]:before:opacity-70";

export type ArtifactTileProps = {
  to: string;
  name: ReactNode;
  /** One muted line; every fact on it should answer a question. */
  meta?: ReactNode;
  headingLevel?: 2 | 3;
  actions?: ReactNode;
} & (
  | {
      /** Small recognition mark in the tile's corner, such as a provider mark. */
      glyph: ReactNode;
      media?: never;
    }
  | {
      /** A 16:10 strip across the top of the tile, such as a report's miniature. */
      media: ReactNode;
      glyph?: never;
    }
);

/** Per-surface tile classes: flat panel tiles, or paper cards on the gallery. */
const TILE_STYLES = {
  panel: {
    // Flat sub-tone card on the panel, a half-pixel hairline for its edge;
    // hover deepens the fill rather than lifting a shadow.
    card: "group relative flex min-w-0 rounded-[var(--inner-radius)] bg-neutral-bg-subtle shadow-[0_0_0_0.5px_var(--neutral-border)] transition-colors duration-150 hover:bg-neutral-bg-muted focus-within:bg-neutral-bg-muted motion-reduce:transition-none dark:bg-neutral-fg/[0.035] dark:hover:bg-neutral-fg/[0.06] dark:focus-within:bg-neutral-fg/[0.06]",
    link: "rounded-[var(--inner-radius)]",
    mediaPadding: "p-1.5",
    mediaWell:
      "overflow-hidden rounded-[calc(var(--inner-radius)-3px)] bg-neutral-bg-muted dark:bg-neutral-bg-dim",
    mediaText: "px-1.5 pt-2 pb-1",
    name: "text-[13px]",
    meta: "mt-0.5",
    actions: "top-2 right-2",
  },
  gallery: {
    card: `group relative flex min-w-0 ${galleryPaper}`,
    link: "rounded-gallery",
    mediaPadding: "p-2",
    // The miniature sits in a framed well of the canvas tint.
    mediaWell:
      "overflow-hidden rounded-[calc(var(--gallery-radius)-6px)] bg-gallery-canvas",
    mediaText: "px-2 pt-3 pb-1.5",
    name: "text-sm",
    meta: "mt-1",
    actions: "top-3.5 right-3.5",
  },
} as const;

/** Compact grid tile: glyph or media, name, one meta line; lifts on hover. */
export function ArtifactTile({
  to,
  name,
  glyph,
  media,
  meta,
  headingLevel = 2,
  actions,
}: ArtifactTileProps) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  const style = TILE_STYLES[useCollectionSurface()];
  return (
    <article className={style.card}>
      <Link
        to={to as never}
        className={`flex min-w-0 flex-1 flex-col ${style.link} ${media ? style.mediaPadding : "p-3.5"} ${focusRing}`}
      >
        {media ? (
          <div aria-hidden="true" className={style.mediaWell}>
            {media}
          </div>
        ) : (
          <span
            aria-hidden="true"
            className="flex h-9 w-12 items-start text-neutral-fg-subtle"
          >
            {glyph}
          </span>
        )}
        <div className={media ? style.mediaText : "mt-6"}>
          <Heading
            className={`truncate pr-6 font-medium text-neutral-fg ${style.name}`}
          >
            {name}
          </Heading>
          {meta && (
            <span
              className={`block truncate text-xs tabular-nums text-neutral-fg-subtle ${style.meta}`}
            >
              {meta}
            </span>
          )}
        </div>
      </Link>
      {actions && (
        // Same touch rule as rows: hidden and untappable until a hovering
        // pointer or focus reveals it; where nothing hovers, muted but visible
        // and tappable, since the menu holds Delete.
        <div
          data-slot="tile-actions"
          className={`absolute ${style.actions} ${revealedActions} ${media ? mediaActionBackdrop : ""}`}
        >
          {actions}
        </div>
      )}
    </article>
  );
}

export type ArtifactRowProps = {
  to: string;
  name: ReactNode;
  glyph: ReactNode;
  /** Muted, inline after the name. */
  meta?: ReactNode;
  /** Right-aligned; hidden while the row's actions show. */
  time?: ReactNode;
  headingLevel?: 2 | 3;
  actions?: ReactNode;
};

/** One reading line: glyph, name, inline meta, time; hover reveals actions. */
export function ArtifactRow({
  to,
  name,
  glyph,
  meta,
  time,
  headingLevel = 2,
  actions,
}: ArtifactRowProps) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  return (
    <li className="group relative flex h-8 min-w-0 items-center rounded-md transition-colors duration-150 hover:bg-neutral-bg-muted focus-within:bg-neutral-bg-muted motion-reduce:transition-none dark:hover:bg-neutral-fg/[0.05] dark:focus-within:bg-neutral-fg/[0.05]">
      <Link
        to={to as never}
        className={`flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 text-[13px] ${focusRing}`}
      >
        <span
          aria-hidden="true"
          className="flex h-4 w-5.5 shrink-0 items-center justify-center text-neutral-fg-subtle"
        >
          {glyph}
        </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden">
          {/* Both truncate; the meta gives way first so the name stays read. */}
          <Heading className="min-w-0 truncate font-medium text-neutral-fg">
            {name}
          </Heading>
          {meta && (
            <span className="min-w-0 shrink-[4] truncate text-neutral-fg-subtle">
              {meta}
            </span>
          )}
        </span>
        {time && (
          <span className="shrink-0 pl-3 text-xs tabular-nums text-neutral-fg-subtle transition-opacity duration-150 group-focus-within:opacity-0 motion-reduce:transition-none [@media(hover:hover)]:group-hover:opacity-0 [@media(hover:none)]:mr-8">
            {time}
          </span>
        )}
      </Link>
      {actions && (
        // Invisible actions must not catch taps meant for the row: with a
        // hovering pointer they take pointer events only once revealed. Touch
        // screens never hover, so there the overflow menu (the page's only
        // Delete) stays visible, muted and tappable, while Open, which only
        // repeats a tap on the row, stays hidden.
        <div
          data-slot="row-actions"
          className={`absolute right-1.5 flex items-center gap-0.5 ${revealedActions}`}
        >
          {actions}
        </div>
      )}
    </li>
  );
}

/**
 * The hover "Open" on a row. The row itself is the link keyboard and screen
 * reader users reach, so this pointer shortcut stays out of the tab order.
 */
export function ArtifactRowOpen({ to }: { to: string }) {
  return (
    <Link
      to={to as never}
      tabIndex={-1}
      aria-hidden="true"
      className={`rounded-md px-2 py-1 text-xs font-medium text-neutral-fg-subtle transition-opacity duration-150 hover:bg-neutral-bg-emphasis hover:text-neutral-fg motion-reduce:transition-none [@media(hover:none)]:hidden ${groupHoverAndFocusWithinReveal}`}
    >
      Open
    </Link>
  );
}

/** Where a row sits: under a group label (heading level 3) or in a flat list. */
export type ArtifactRowPlacement = { grouped: boolean; headingLevel: 2 | 3 };

const FLAT: ArtifactRowPlacement = { grouped: false, headingLevel: 2 };
const GROUPED: ArtifactRowPlacement = { grouped: true, headingLevel: 3 };

/**
 * Rows under sticky, collapsible group labels. A single group renders as a
 * flat list: a label that every row shares tells the reader nothing.
 */
export function ArtifactRowGroups<T>({
  groups,
  renderRow,
}: {
  groups: readonly CollectionGroup<T>[];
  renderRow: (item: T, placement: ArtifactRowPlacement) => ReactNode;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const gallery = useCollectionSurface() === "gallery";
  // On the gallery canvas the list is one sheet of paper.
  const sheet = gallery
    ? "rounded-gallery bg-gallery-paper p-1.5 shadow-[var(--shadow-sm)]"
    : "";

  if (groups.length < 2) {
    return (
      <ul className={`flex flex-col ${sheet}`}>
        {groups.flatMap((group) =>
          group.items.map((item) => renderRow(item, FLAT)),
        )}
      </ul>
    );
  }

  const toggle = (key: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className={`flex flex-col gap-1.5 ${sheet}`}>
      {groups.map((group) => {
        const open = !collapsed.has(group.key);
        const bodyId = `artifact-group-${group.key}`;
        return (
          <section key={group.key}>
            <h2
              className={`sticky top-0 z-10 ${gallery ? "bg-gallery-paper" : "bg-neutral-bg"}`}
            >
              <button
                type="button"
                aria-expanded={open}
                aria-controls={bodyId}
                onClick={() => toggle(group.key)}
                className={`flex h-7.5 w-full items-center gap-1.5 rounded-md px-2 text-left text-xs font-medium text-neutral-fg-subtle transition-colors duration-150 hover:bg-neutral-bg-muted motion-reduce:transition-none dark:hover:bg-neutral-fg/[0.05] ${focusRing}`}
              >
                <ChevronDownIcon
                  aria-hidden
                  className={`h-3.5 w-3.5 transition-transform duration-150 motion-reduce:transition-none ${open ? "" : "-rotate-90"}`}
                />
                {group.label}
                <span className="font-normal tabular-nums">
                  {group.items.length}
                </span>
              </button>
            </h2>
            {/* Collapse animates the row track from 1fr to 0fr; inert keeps
                folded rows out of the tab order and the accessibility tree. */}
            <div
              id={bodyId}
              inert={!open}
              aria-hidden={!open}
              className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
                open
                  ? "grid-rows-[1fr] opacity-100"
                  : "grid-rows-[0fr] opacity-0"
              }`}
            >
              <ul className="flex min-h-0 flex-col overflow-hidden">
                {group.items.map((item) => renderRow(item, GROUPED))}
              </ul>
            </div>
          </section>
        );
      })}
    </div>
  );
}
