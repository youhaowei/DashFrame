import { useShellStore } from "@/lib/stores/shell-store";
import { Button, cn } from "@wystack/ui-react";
import {
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
} from "@wystack/ui-react/icons";
import {
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";

export interface WorkbenchPanes {
  leftOpen: boolean;
  rightOpen: boolean;
  setLeftOpen: (open: boolean) => void;
  setRightOpen: (open: boolean) => void;
  toggleLeft: () => void;
  toggleRight: () => void;
}

/**
 * Whether a workbench's panes are open, remembered per viewer for each kind of
 * artifact: collapsing the inspector on one insight collapses it on every
 * insight, and leaves data sources alone. `artifactType` is any stable name
 * the page picks ("insight", "data-source", "draft").
 */
export function useWorkbenchPanes(artifactType: string): WorkbenchPanes {
  const leftOpen = useShellStore(
    (s) => s.workbenchPanes[artifactType]?.left ?? true,
  );
  const rightOpen = useShellStore(
    (s) => s.workbenchPanes[artifactType]?.right ?? true,
  );
  const setPaneOpen = useShellStore((s) => s.setWorkbenchPaneOpen);

  const setLeftOpen = useCallback(
    (open: boolean) => setPaneOpen(artifactType, "left", open),
    [setPaneOpen, artifactType],
  );
  const setRightOpen = useCallback(
    (open: boolean) => setPaneOpen(artifactType, "right", open),
    [setPaneOpen, artifactType],
  );

  return {
    leftOpen,
    rightOpen,
    setLeftOpen,
    setRightOpen,
    toggleLeft: useCallback(
      () => setLeftOpen(!leftOpen),
      [setLeftOpen, leftOpen],
    ),
    toggleRight: useCallback(
      () => setRightOpen(!rightOpen),
      [setRightOpen, rightOpen],
    ),
  };
}

/** Both panes' widths (`w-64` + `w-60`) plus the narrowest useful canvas. */
export const CRAMPED_WORKBENCH_WIDTH = 256 + 240 + 480;

interface ElementWidthStore {
  subscribe: (onStoreChange: () => void) => () => void;
  getWidth: () => number | null;
}

const elementWidthStores = new WeakMap<Element, ElementWidthStore>();

function getElementWidthStore(element: Element): ElementWidthStore {
  const existing = elementWidthStores.get(element);
  if (existing) return existing;

  let lastNonZeroWidth: number | null = null;
  let seeded = false;
  const listeners = new Set<() => void>();
  let observer: ResizeObserver | null = null;

  const seed = () => {
    if (seeded) return;
    seeded = true;
    const width = element.getBoundingClientRect().width;
    if (width > 0) lastNonZeroWidth = width;
  };

  const store: ElementWidthStore = {
    getWidth() {
      seed();
      return lastNonZeroWidth;
    },
    subscribe(onStoreChange) {
      seed();
      listeners.add(onStoreChange);
      if (!observer) {
        observer = new ResizeObserver(([entry]) => {
          const width = entry?.contentRect.width ?? 0;
          // Ignore 0 while hidden (`display: none`) so hiding a mounted
          // workbench does not flip cramped state and reset pane choices.
          if (width <= 0 || width === lastNonZeroWidth) return;
          lastNonZeroWidth = width;
          for (const listener of listeners) listener();
        });
        observer.observe(element);
      }
      return () => {
        listeners.delete(onStoreChange);
        if (listeners.size === 0 && observer) {
          observer.disconnect();
          observer = null;
        }
      };
    },
  };

  elementWidthStores.set(element, store);
  return store;
}

/**
 * Whether `element` is narrower than `minWidth`: on a small window, a
 * workbench this narrow would squeeze its canvas until titles truncate and
 * legends drop entries, so it folds its inspector away instead. Without
 * ResizeObserver (non-visual runtimes) it reports `false`.
 */
export function useCramped(element: Element | null, minWidth: number) {
  const store = useMemo(
    () =>
      element && typeof ResizeObserver !== "undefined"
        ? getElementWidthStore(element)
        : null,
    [element],
  );
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      store ? store.subscribe(onStoreChange) : () => {},
    [store],
  );
  const getSnapshot = useCallback(() => {
    const width = store?.getWidth() ?? null;
    return width !== null && width < minWidth;
  }, [store, minWidth]);
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

/**
 * A pane that folds away by itself while the workbench is cramped. While
 * cramped, the pane toggle opens and closes it for this visit only; the
 * remembered (wide-window) choice is never written, so widening the window
 * brings back exactly what the user last chose there.
 */
export function useCrampedPane({
  cramped,
  available,
  open,
  toggle,
}: {
  cramped: boolean;
  /** Whether the pane applies at all to what the canvas shows. */
  available: boolean;
  /** The remembered choice. */
  open: boolean;
  /** Writes the remembered choice. */
  toggle: () => void;
}) {
  const [openedWhileCramped, setOpenedWhileCramped] = useState(false);
  // Each cramped stretch starts folded (adjusted during render).
  const [wasCramped, setWasCramped] = useState(cramped);
  if (wasCramped !== cramped) {
    setWasCramped(cramped);
    setOpenedWhileCramped(false);
  }
  return {
    shown: available && (cramped ? openedWhileCramped : open),
    toggle: cramped ? () => setOpenedWhileCramped((opened) => !opened) : toggle,
  };
}

export interface WorkbenchProps extends Omit<
  ComponentProps<"div">,
  "children"
> {
  /** The artifact's own configuration. */
  left?: ReactNode;
  leftOpen?: boolean;
  /** Inspector for the selected part of the artifact. */
  right?: ReactNode;
  /**
   * Whether the inspector shows. A page with nothing selected to inspect
   * passes `false` whatever the remembered state is.
   */
  rightOpen?: boolean;
  /** The artifact itself: canvas, preview grid, draft under review. */
  children: ReactNode;
}

const PANE =
  // Shrinkable, so on a narrow window the panes give way before the centre
  // does: its header holds the only controls that collapse them.
  "h-full min-w-0 overflow-hidden transition-[width] duration-200 motion-reduce:transition-none";

/**
 * The shared artifact workbench: configuration on the left, the artifact in
 * the centre, an inspector on the right. A collapsed pane animates to zero
 * width and leaves the tab order and the accessibility tree, so its controls
 * cannot be reached while hidden.
 */
export function Workbench({
  left,
  leftOpen = true,
  right,
  rightOpen = true,
  children,
  className,
  ...props
}: WorkbenchProps) {
  return (
    <div
      {...props}
      className={cn("flex h-full min-w-0 overflow-hidden", className)}
    >
      {left !== undefined && (
        <aside
          inert={!leftOpen}
          aria-hidden={!leftOpen}
          className={cn(PANE, leftOpen ? "w-64" : "w-0")}
        >
          {/* Fixed width while the pane slides; capped so a window too
              narrow for every pane squeezes the content, not clips it. */}
          <div className="h-full w-64 max-w-full">{left}</div>
        </aside>
      )}

      <section className="flex min-w-[min(18rem,100%)] flex-1 flex-col gap-2 overflow-hidden px-1.5 py-2">
        {children}
      </section>

      {right !== undefined && (
        <aside
          inert={!rightOpen}
          aria-hidden={!rightOpen}
          className={cn(PANE, rightOpen ? "w-60" : "w-0")}
        >
          <div className="h-full w-60 max-w-full min-w-0">{right}</div>
        </aside>
      )}
    </div>
  );
}

const PANE_TOGGLE_ICONS = {
  left: { open: PanelLeftOpenIcon, close: PanelLeftCloseIcon },
  right: { open: PanelRightOpenIcon, close: PanelRightCloseIcon },
} as const;

/** The icon button that collapses or expands one workbench pane. */
export function WorkbenchPaneToggle({
  side,
  open,
  paneName,
  onToggle,
}: {
  side: "left" | "right";
  open: boolean;
  /** Names the pane in the button's label: "Collapse {paneName} pane". */
  paneName: string;
  onToggle: () => void;
}) {
  const icon = PANE_TOGGLE_ICONS[side][open ? "close" : "open"];
  return (
    <Button
      size="sm"
      variant="ghost"
      icon={icon}
      iconOnly
      label={open ? `Collapse ${paneName} pane` : `Expand ${paneName} pane`}
      onClick={onToggle}
    />
  );
}
