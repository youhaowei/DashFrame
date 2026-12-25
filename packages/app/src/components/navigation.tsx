import { useQuery_experimental as useQuery } from "convex/react";
import {
  useColumnReviewDialog,
  useWaitingColumnReviews,
} from "@/components/column-reviews/column-reviews";
import { queryStatus } from "@/data/query-status";
import { DashFrameLogo } from "@/components/DashFrameLogo";
import { ThemeToggle } from "@/components/theme-toggle";
import { ShelfPanel } from "@/components/shelf/NavShelf";
import { PerfHud } from "@/lib/perf";
import { usePlatform } from "@/lib/platform";
import { useShellStore } from "@/lib/stores/shell-store";
import {
  useCommandPalette,
  useCommandPaletteShortcutLabel,
} from "@/components/shell/command-palette-store";
import { useMobileNav } from "@/components/shell/mobile-nav-store";
import { api } from "@dashframe/convex-backend/api";
import { Link, useLocation } from "@tanstack/react-router";

import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  Dock,
  Surface,
  cn,
} from "@wystack/ui-react";
import {
  type LucideIcon,
  CloseIcon,
  DatabaseIcon,
  FileIcon,
  GithubIcon,
  GridIcon,
  SearchIcon,
  SettingsIcon,
  ShieldIcon,
} from "@wystack/ui-react/icons";
import { type ReactNode, useEffect } from "react";

import {
  DESKTOP_NAV_BREAKPOINT_CLASS,
  DESKTOP_NAV_WIDTH,
} from "./shell/layout-constants";

const FOOTER_ROW_CLASS =
  "group flex h-6 w-full items-center gap-2 rounded-md px-2 text-xs transition-colors duration-150 hover:bg-neutral-bg/50 focus-visible:ring-2 focus-visible:ring-neutral-ring focus-visible:outline-none motion-reduce:transition-none dark:hover:bg-neutral-fg/[0.04]";

type NavItem = {
  name: string;
  href: string;
  description: string;
  icon: LucideIcon;
  activePrefixes: string[];
};

const navItems: NavItem[] = [
  {
    name: "Dashboards",
    href: "/dashboards",
    description: "Build and view dashboards",
    icon: GridIcon,
    activePrefixes: ["/dashboards"],
  },
  {
    name: "Data sources",
    href: "/data-sources",
    description: "Manage data sources",
    icon: DatabaseIcon,
    activePrefixes: ["/data-sources"],
  },
  {
    name: "Drafts",
    href: "/drafts",
    description: "Drafts",
    icon: FileIcon,
    activePrefixes: ["/drafts"],
  },
];

interface SidebarContentProps {
  onNavigate?: () => void;
  /**
   * Extra rows for the footer, below Settings/Open source — dev tooling like
   * the perf HUD. Supplied only by the desktop nav so the mobile dialog doesn't
   * mount a second instance (duplicate hotkey listeners, duplicate panels).
   */
  footerSlot?: ReactNode;
  /** The shelf, above the footer. Desktop only: one shelf is mounted. */
  shelfSlot?: ReactNode;
  pendingDraftCount: number;
}

function SidebarContent({
  onNavigate,
  footerSlot,
  shelfSlot,
  pendingDraftCount,
}: SidebarContentProps) {
  const pathname = useLocation({ select: (l) => l.pathname });
  const settingsActive =
    pathname === "/settings" || pathname.startsWith("/settings/");

  return (
    <div className="flex h-full flex-col">
      {/* Header — the logo on a lifted tile, the app's mark in the chrome. */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 pr-2 pl-3">
        <Link
          to="/dashboards"
          className="group flex items-center gap-2.5 transition-colors duration-150 hover:text-palette-primary motion-reduce:transition-none"
        >
          <Surface
            elevation="raised"
            className="flex size-6 shrink-0 items-center justify-center rounded-[var(--surface-radius)] text-neutral-fg transition-shadow duration-150 group-hover:shadow-[var(--shadow-lg)] motion-reduce:transition-none"
          >
            <DashFrameLogo className="size-4" />
          </Surface>
          <span className="text-[13.5px] font-semibold tracking-tight">
            DashFrame
          </span>
        </Link>
        <ThemeToggle />
      </div>

      {/* Navigation Links */}
      <nav className="flex-1 space-y-px overflow-y-auto px-2 pt-1 pb-2">
        <SearchRow onOpen={onNavigate} />
        {navItems.map((item) => {
          const isActive = item.activePrefixes.some(
            (prefix) =>
              pathname === prefix || pathname.startsWith(`${prefix}/`),
          );

          return (
            <Link
              key={item.name}
              to={item.href as never}
              onClick={onNavigate}
              className={cn(
                // 13px / 28px rows: the nav is chrome, quieter than content.
                "group flex h-7 items-center gap-2.5 rounded-md px-2 text-[13px] transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-neutral-ring focus-visible:outline-none motion-reduce:transition-none",
                isActive
                  ? "bg-neutral-bg/85 font-medium text-neutral-fg shadow-[var(--shadow-xs)] dark:bg-neutral-fg/[0.07]"
                  : "text-neutral-fg-subtle hover:bg-neutral-bg/50 hover:text-neutral-fg dark:hover:bg-neutral-fg/[0.04]",
              )}
            >
              <item.icon
                className={cn(
                  "size-[15px] shrink-0",
                  isActive
                    ? "text-neutral-fg"
                    : "text-neutral-fg-subtle group-hover:text-neutral-fg",
                )}
              />
              <span className="truncate">{item.name}</span>
              {item.href === "/drafts" && pendingDraftCount > 0 ? (
                <Badge
                  variant="soft"
                  color="secondary"
                  className="ml-auto h-4 min-w-4 justify-center px-1 text-[10px] tabular-nums"
                  // A bare digit next to "Drafts" reads as "Drafts 3" to a
                  // screen reader, which says nothing about what the 3 counts.
                  aria-label={
                    pendingDraftCount === 1
                      ? "1 draft waiting for review"
                      : `${pendingDraftCount} drafts waiting for review`
                  }
                >
                  {pendingDraftCount}
                </Badge>
              ) : null}
            </Link>
          );
        })}
        <ColumnRequestsRow onOpen={onNavigate} />
      </nav>

      {shelfSlot ? (
        <div className="mx-2 border-t border-neutral-border-subtle pt-2">
          {shelfSlot}
        </div>
      ) : null}

      {/* Footer: Settings, the source link, and dev tooling. */}
      <div className="space-y-px px-2 pt-1 pb-2">
        <Link
          to="/settings"
          onClick={onNavigate}
          className={cn(
            FOOTER_ROW_CLASS,
            settingsActive
              ? "font-medium text-neutral-fg"
              : "text-neutral-fg-subtle hover:text-neutral-fg",
          )}
        >
          <SettingsIcon className="size-3.5 shrink-0" />
          <span>Settings</span>
        </Link>
        <a
          href="https://github.com/youhaowei/dashframe"
          target="_blank"
          rel="noopener noreferrer"
          className={cn(
            FOOTER_ROW_CLASS,
            "text-neutral-fg-subtle hover:text-neutral-fg",
          )}
        >
          <GithubIcon className="size-3.5 shrink-0" />
          <span>Open source</span>
        </a>
        {footerSlot}
      </div>
    </div>
  );
}

/** Agents waiting for a person to allow columns; absent while none do. */
function ColumnRequestsRow({ onOpen }: { onOpen?: () => void }) {
  const reviews = useWaitingColumnReviews();
  const review = useColumnReviewDialog((state) => state.review);
  const count =
    reviews?.reduce((total, { fields }) => total + fields.length, 0) ?? 0;
  if (count === 0) return null;
  return (
    <Button
      variant="ghost"
      color="secondary"
      label="Column requests"
      onClick={() => {
        // Close the mobile drawer first, so the dialog is not stacked on it.
        onOpen?.();
        review();
      }}
      className="group h-7 w-full justify-start gap-2.5 rounded-md px-2 text-[13px] font-normal text-neutral-fg-subtle hover:bg-neutral-bg/50 hover:text-neutral-fg dark:hover:bg-neutral-fg/[0.04]"
    >
      <ShieldIcon
        aria-hidden
        className="size-[15px] shrink-0 text-neutral-fg-subtle group-hover:text-neutral-fg"
      />
      <span className="truncate">Column requests</span>
      <Badge
        variant="soft"
        color="secondary"
        className="ml-auto h-4 min-w-4 justify-center px-1 text-[10px] tabular-nums"
        aria-label={`${count} ${count === 1 ? "column" : "columns"} waiting for review`}
      >
        {count}
      </Badge>
    </Button>
  );
}

/**
 * Opens the command palette. A flat row like the links below it, not a
 * search well: typing happens in the palette.
 */
function SearchRow({ onOpen }: { onOpen?: () => void }) {
  const openPalette = useCommandPalette((state) => state.setOpen);
  const shortcut = useCommandPaletteShortcutLabel();
  const { isMacOS } = usePlatform();
  return (
    <Button
      variant="ghost"
      color="secondary"
      label="Search"
      onClick={() => {
        // Close the mobile drawer first, so the palette is not stacked on it.
        onOpen?.();
        openPalette(true);
      }}
      aria-keyshortcuts={isMacOS ? "Meta+K" : "Control+K"}
      // A quiet well, not a nav row: it opens the palette, where typing happens.
      className="group mb-2 h-7 w-full justify-start gap-2 rounded-md bg-neutral-bg/55 px-2 text-xs font-normal text-neutral-fg-subtle shadow-[0_0_0_0.5px_var(--neutral-border)] hover:bg-neutral-bg/80 hover:text-neutral-fg dark:bg-neutral-fg/[0.04] dark:hover:bg-neutral-fg/[0.07]"
    >
      <SearchIcon
        aria-hidden
        className="size-3.5 shrink-0 text-neutral-fg-subtle group-hover:text-neutral-fg"
      />
      <span className="truncate">Search…</span>
      <kbd className="ml-auto rounded bg-neutral-fg/[0.06] px-1.5 font-sans text-[10.5px] leading-4 text-neutral-fg-subtle">
        {shortcut}
      </kbd>
    </Button>
  );
}

export function Navigation() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { open: isOpen, setOpen: setIsOpen } = useMobileNav();
  const { data: draftCount = 0 } = queryStatus(
    useQuery({ query: api.app.listDraftCount, args: {} }),
  );

  const leftNavOpen = useShellStore((s) => s.leftNavOpen);
  const { hasInsetTrafficLights } = usePlatform();

  // Route changes must dismiss the modal drawer.
  useEffect(() => setIsOpen(false), [pathname, setIsOpen]);

  return (
    <>
      {/* Desktop nav — a flat left Dock (surface={false}): window chrome on the
          canvas, not a floating card, so the Stage stays the primary surface.
          It runs the full window height beside the top bar. Visibility is
          driven from the top-bar toggle via the shell store. */}
      <Dock
        side="left"
        open={leftNavOpen}
        width={DESKTOP_NAV_WIDTH}
        surface={false}
        className={cn("hidden", DESKTOP_NAV_BREAKPOINT_CLASS)}
        aria-label="Primary navigation"
      >
        <div
          className="flex h-full flex-col"
          style={{ width: DESKTOP_NAV_WIDTH }}
        >
          {/* The macOS traffic lights sit here while the nav is open: a row
              the height of the top bar, draggable like it, above the logo. */}
          {hasInsetTrafficLights && (
            <div
              data-testid="nav-traffic-light-row"
              className="titlebar-drag-region h-10 shrink-0"
              aria-hidden
            />
          )}
          <SidebarContent
            pendingDraftCount={draftCount}
            footerSlot={<PerfHud />}
            shelfSlot={leftNavOpen ? <ShelfPanel targetId="shelf-nav" /> : null}
          />
        </div>
      </Dock>

      {/* Mobile Sidebar Dialog */}
      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent
          className="max-w-xs gap-0 border-0 p-0"
          showCloseButton={false}
        >
          <div className="flex h-screen flex-col">
            <div className="flex items-center justify-between border-b border-neutral-border/60 p-4">
              <span className="text-sm font-semibold">Menu</span>
              <Button
                variant="ghost"
                icon={CloseIcon}
                iconOnly
                label="Close menu"
                onClick={() => setIsOpen(false)}
              />
            </div>
            <div className="flex-1 overflow-y-auto">
              <SidebarContent
                pendingDraftCount={draftCount}
                onNavigate={() => setIsOpen(false)}
              />
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
