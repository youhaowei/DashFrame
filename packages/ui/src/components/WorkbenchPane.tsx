import {
  Button,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Switch,
  Tooltip,
  cn,
} from "@wystack/ui-react";
import {
  ChevronDownIcon,
  ChevronsUpIcon,
  CloseIcon,
  PlusIcon,
} from "@wystack/ui-react/icons";
import type { LucideIcon } from "@wystack/ui-react/icons";
import {
  type ComponentProps,
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";

/**
 * Whether a scroll viewport's content is taller than the viewport would be
 * without the jump bar. The bar takes its height from the viewport, so
 * comparing against the shrunken viewport alone would keep the bar showing
 * once the sections fit without it. Watches the viewport, its content and the
 * bar, so opening a section or resizing the window updates it. Without
 * ResizeObserver (non-visual runtimes) it reports `false`.
 */
function useViewportOverflow() {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const [jumpBar, setJumpBar] = useState<HTMLDivElement | null>(null);
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    if (!viewport || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const barHeight = jumpBar?.offsetHeight ?? 0;
      setOverflowing(
        viewport.scrollHeight > viewport.clientHeight + barHeight + 1,
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    for (const child of Array.from(viewport.children)) observer.observe(child);
    if (jumpBar) observer.observe(jumpBar);
    measure();
    return () => observer.disconnect();
  }, [viewport, jumpBar]);
  return { viewportRef: setViewport, jumpBarRef: setJumpBar, overflowing };
}

export function useWorkbenchPaneSections<const T extends string>(
  ids: readonly T[],
  defaultOpen = true,
  /** The sections on screen now, when some come and go. */
  visibleIds: readonly T[] = ids,
) {
  const [openSections, setOpenSections] = useState<Record<T, boolean>>(
    () =>
      Object.fromEntries(ids.map((id) => [id, defaultOpen])) as Record<
        T,
        boolean
      >,
  );
  const sectionRefs = useRef<Partial<Record<T, HTMLDivElement | null>>>({});
  const allCollapsed = visibleIds.every((id) => !openSections[id]);
  const setSectionOpen = useCallback((id: T, open: boolean) => {
    setOpenSections((current) => ({ ...current, [id]: open }));
  }, []);
  const jumpToSection = useCallback((id: T) => {
    // Move focus to the section's header first: opening the section can fit
    // the pane and unmount the jump bar, which would drop focus to the page.
    sectionRefs.current[id]
      ?.querySelector<HTMLElement>("[data-workbench-section-trigger]")
      ?.focus({ preventScroll: true });
    setOpenSections((current) => ({ ...current, [id]: true }));
    requestAnimationFrame(() =>
      sectionRefs.current[id]?.scrollIntoView({
        block: "start",
        behavior:
          window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ===
          true
            ? "auto"
            : "smooth",
      }),
    );
  }, []);
  const toggleAll = useCallback(() => {
    if (allCollapsed) {
      const firstId = visibleIds[0];
      if (firstId) {
        sectionRefs.current[firstId]
          ?.querySelector<HTMLButtonElement>("[data-workbench-section-trigger]")
          ?.focus();
      }
    }
    setOpenSections((current) => {
      const shouldOpen = visibleIds.every((id) => !current[id]);
      return Object.fromEntries(ids.map((id) => [id, shouldOpen])) as Record<
        T,
        boolean
      >;
    });
  }, [allCollapsed, ids, visibleIds]);
  const registerSection = useCallback(
    (id: T) => (node: HTMLDivElement | null) => {
      sectionRefs.current[id] = node;
    },
    [],
  );
  // The jump bar earns its place only once the sections no longer fit: give
  // `viewportRef` to the pane's scroll viewport and `jumpBarRef` to the
  // header (`WorkbenchPaneHeader`), and show the bar while `overflowing`.
  const { viewportRef, jumpBarRef, overflowing } = useViewportOverflow();
  return {
    openSections,
    allCollapsed,
    setSectionOpen,
    jumpToSection,
    toggleAll,
    registerSection,
    viewportRef,
    jumpBarRef,
    overflowing,
  };
}

export interface WorkbenchPaneSectionProps {
  title: string;
  icon: LucideIcon;
  open: boolean;
  summary: string;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}

export const WorkbenchPaneSection = forwardRef<
  HTMLDivElement,
  WorkbenchPaneSectionProps
>(function WorkbenchPaneSection(
  { title, icon: Icon, open, summary, onOpenChange, children },
  ref,
) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <div ref={ref} className="border-t border-neutral-border-subtle py-1">
        <CollapsibleTrigger
          render={
            <button
              type="button"
              data-workbench-section-trigger
              className="flex h-7 w-full items-center gap-2 rounded-md px-1.5 text-left text-[13px] text-neutral-fg transition-colors duration-150 hover:bg-neutral-bg-muted focus-visible:ring-2 focus-visible:ring-neutral-ring focus-visible:outline-none motion-reduce:transition-none"
            >
              <Icon
                aria-hidden
                className="h-3.5 w-3.5 shrink-0 text-neutral-fg-subtle"
              />
              <span className="shrink-0">{title}</span>
              {!open && (
                <span className="ml-auto min-w-0 truncate text-[11px] text-neutral-fg-subtle">
                  {summary}
                </span>
              )}
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "h-3.5 w-3.5 shrink-0 text-neutral-fg-subtle transition-transform motion-reduce:transition-none",
                  !open && "-rotate-90",
                  open && "ml-auto",
                )}
              />
            </button>
          }
        />
        <CollapsibleContent className="pt-1 pb-2">
          {children}
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
});

/**
 * Pane title, with the jump bar under it while the sections overflow. Sits
 * above the pane's scrolling sections.
 */
export function WorkbenchPaneHeader({
  title,
  jumpBarRef,
  children,
}: {
  title: string;
  /** `useWorkbenchPaneSections().jumpBarRef`, so the bar's height is measured. */
  jumpBarRef?: (node: HTMLDivElement | null) => void;
  children?: ReactNode;
}) {
  return (
    <div className="shrink-0 px-3 pt-2.5 pb-1">
      <h2 className="flex h-6 items-center px-1.5 text-[13px] font-semibold">
        {title}
      </h2>
      {children && (
        <div ref={jumpBarRef} className="pt-0.5 pb-1">
          {children}
        </div>
      )}
    </div>
  );
}

export interface WorkbenchJumpItem {
  id: string;
  label: string;
  icon: LucideIcon;
}

export function WorkbenchJumpBar({
  items,
  onJump,
  allCollapsed,
  onToggleAll,
}: {
  items: readonly WorkbenchJumpItem[];
  onJump: (id: string) => void;
  allCollapsed: boolean;
  onToggleAll: () => void;
}) {
  const allLabel = allCollapsed ? "Expand all" : "Collapse all";
  return (
    <nav aria-label="Workbench sections" className="flex items-center gap-0.5">
      {items.map((item) => (
        <Tooltip key={item.id} content={`Jump to ${item.label}`}>
          <Button
            size="sm"
            variant="ghost"
            icon={item.icon}
            iconOnly
            label={`Jump to ${item.label}`}
            onClick={() => onJump(item.id)}
            className="h-6.5 w-6.5 text-neutral-fg-subtle hover:text-neutral-fg [&_svg]:size-3.5"
          />
        </Tooltip>
      ))}
      <span className="flex-1" />
      <Tooltip content={allLabel}>
        <Button
          size="sm"
          variant="ghost"
          icon={ChevronsUpIcon}
          iconOnly
          label={allLabel}
          onClick={onToggleAll}
          className={cn(
            "h-6.5 w-6.5 text-neutral-fg-subtle hover:text-neutral-fg [&_svg]:size-3.5",
            allCollapsed && "rotate-180",
          )}
        />
      </Tooltip>
    </nav>
  );
}

export interface WorkbenchChipProps {
  dragHandle?: ReactNode;
  icon: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  /** Put the description on its own line; for long qualifiers. */
  stacked?: boolean;
  /** Optional complete main-content trigger, used by anchored popovers. */
  content?: ReactNode;
  trailing?: ReactNode;
  open?: boolean;
  removeLabel?: string;
  onRemove?: () => void;
  className?: string;
}

/**
 * A chip's text. A short qualifier reads after the title on one line, as
 * filter chips read "region equals North". `stacked` moves a long qualifier,
 * such as a join condition, onto its own line so neither part truncates the
 * other. Use it inside a custom chip trigger too, so every chip reads alike.
 */
export function WorkbenchChipLabel({
  title,
  description,
  stacked = false,
}: {
  title?: ReactNode;
  description?: ReactNode;
  stacked?: boolean;
}) {
  const hasDescription = description != null && description !== "";
  const fullText =
    typeof title === "string" && typeof description === "string"
      ? `${title} · ${description}`
      : undefined;
  return (
    <span
      title={fullText}
      className={cn(
        "flex min-w-0 flex-1 text-left",
        stacked
          ? "flex-col"
          : // One line that wraps its overflow out of sight: the qualifier
            // shows only when it fits whole beside the name, so a long name
            // truncates once instead of both halves truncating.
            "h-4 flex-wrap items-baseline gap-x-1.5 overflow-hidden",
      )}
    >
      <span
        className={cn(
          "min-w-0 truncate font-medium text-neutral-fg",
          !stacked && "max-w-full leading-4",
        )}
      >
        {title}
      </span>
      {hasDescription && (
        <span
          className={cn(
            "min-w-0 truncate text-[11px] text-neutral-fg-subtle group-hover:text-neutral-fg group-focus-within:text-neutral-fg group-data-[open]:text-neutral-fg",
            stacked ? "leading-4" : "max-w-full leading-4",
          )}
        >
          {description}
        </span>
      )}
    </span>
  );
}

export function WorkbenchChip({
  dragHandle,
  icon,
  title,
  description,
  stacked,
  content,
  trailing,
  open = false,
  removeLabel,
  onRemove,
  className,
}: WorkbenchChipProps) {
  return (
    <div
      data-open={open || undefined}
      className={cn(
        "group flex min-h-7 min-w-0 items-center gap-1.5 rounded-md bg-neutral-bg-muted/70 px-1.5 py-0.5 text-xs transition-colors duration-150 hover:bg-neutral-bg-muted data-[open]:bg-neutral-bg-emphasis focus-within:bg-neutral-bg-muted motion-reduce:transition-none",
        className,
      )}
    >
      <span className="grid h-4 w-4 shrink-0 place-items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        {dragHandle}
      </span>
      {/* The icon is an indicator, not the subject: it sits at the label's
          12px text size whatever size the caller passes. */}
      <span className="grid h-4 w-4 shrink-0 place-items-center text-neutral-fg-subtle [&>svg]:h-3 [&>svg]:w-3">
        {icon}
      </span>
      {content ?? (
        <WorkbenchChipLabel
          title={title}
          description={description}
          stacked={stacked}
        />
      )}
      {trailing}
      {removeLabel && onRemove && (
        <button
          type="button"
          aria-label={removeLabel}
          title={removeLabel}
          className="grid h-5 w-5 shrink-0 place-items-center rounded text-neutral-fg-subtle opacity-0 transition-opacity hover:bg-neutral-bg-emphasis hover:text-neutral-fg group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 focus-visible:ring-2 focus-visible:ring-neutral-ring focus-visible:outline-none"
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
        >
          <CloseIcon aria-hidden className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}

/**
 * "+ Add field": a quiet ghost text row under a section's chips. It is an
 * action, not an unset value, so it carries no dashed outline; the dashed
 * mark stays on unset selections.
 */
export const WorkbenchAddRow = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement>
>(function WorkbenchAddRow({ children, className, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      className={cn(
        "flex h-7 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-xs text-neutral-fg-subtle transition-colors duration-150 hover:bg-neutral-bg-muted hover:text-neutral-fg focus-visible:ring-2 focus-visible:ring-neutral-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent motion-reduce:transition-none",
        className,
      )}
      {...props}
    >
      <span className="grid size-4 shrink-0 place-items-center">
        <PlusIcon aria-hidden className="size-3.5" />
      </span>
      {children}
    </button>
  );
});

/**
 * Toggles in panes share the input well: sub tone and a hairline border at
 * rest, a primary fill once on. Child selectors resize the stdui thumb, which
 * takes no className of its own.
 */
export function WorkbenchSwitch({
  className,
  ...props
}: ComponentProps<typeof Switch>) {
  return (
    <Switch
      className={cn(
        "h-4 w-7 cursor-pointer border border-neutral-border p-px data-[checked]:border-palette-primary data-[unchecked]:bg-neutral-bg-subtle",
        "[&>span]:h-3 [&>span]:w-3 [&>span]:shadow-sm data-[checked]:[&>span]:translate-x-3",
        className,
      )}
      {...props}
    />
  );
}

/** Checkboxes in panes: an input well at rest, a primary fill when checked. */
export function WorkbenchCheckbox({
  className,
  ...props
}: ComponentProps<typeof Checkbox>) {
  return (
    <Checkbox
      className={cn(
        "cursor-pointer border-neutral-border bg-neutral-bg-subtle data-[checked]:border-palette-primary [&_svg]:h-3 [&_svg]:w-3",
        className,
      )}
      {...props}
    />
  );
}
