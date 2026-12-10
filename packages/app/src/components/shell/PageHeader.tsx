import { cn } from "@wystack/ui-react";
import type { ReactNode, Ref } from "react";

/**
 * The one page header: every collection, report, and settings page opens with
 * the same 48px line — the page's name, a muted fact or two beside it, and its
 * actions on the right — over a hairline. Where the page sits is the app bar's
 * breadcrumb, not this header's.
 *
 * `tools` (search, sort, view toggles) sit between the name and the actions;
 * on a narrow window they wrap onto their own line below.
 */
export function PageHeader({
  title,
  titleRef,
  titleIcon,
  meta,
  tools,
  actions,
  className,
}: {
  title: ReactNode;
  /** Focus target after a search clears or a dialog returns focus. */
  titleRef?: Ref<HTMLHeadingElement>;
  titleIcon?: ReactNode;
  /** Muted, on the title's baseline: a count or the artifact's contents. */
  meta?: ReactNode;
  tools?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        "flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-neutral-border-subtle py-2 pr-3 pl-4 sm:pl-5",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 basis-40 items-baseline gap-2.5">
        {titleIcon && (
          <span
            aria-hidden="true"
            className="flex size-4 shrink-0 items-center justify-center self-center text-neutral-fg-subtle"
          >
            {titleIcon}
          </span>
        )}
        <h1
          ref={titleRef}
          tabIndex={titleRef ? -1 : undefined}
          className="min-w-0 truncate text-[15px] leading-6 font-semibold tracking-[-0.01em] text-neutral-fg focus:outline-none focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-neutral-ring"
        >
          {title}
        </h1>
        {meta !== undefined && meta !== null && (
          <span className="min-w-0 shrink-[2] truncate text-[13px] tabular-nums text-neutral-fg-subtle">
            {meta}
          </span>
        )}
      </div>
      {tools}
      {actions && (
        // Wraps its own buttons on a window too narrow for the row (a report
        // in edit mode carries several), instead of overflowing it.
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-1.5">
          {actions}
        </div>
      )}
    </header>
  );
}
