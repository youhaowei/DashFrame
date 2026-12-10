import { cn } from "@wystack/ui-react";
import { useRef, type KeyboardEvent, type ReactNode } from "react";

export interface SegmentedControlOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

export interface SegmentedControlProps<T extends string> {
  /** Accessible name of the group. */
  label: string;
  value: T;
  options: readonly SegmentedControlOption<T>[];
  onValueChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}

/**
 * One choice from a few, side by side: a radio group drawn as a compact
 * segmented control. The checked segment lifts on a subtle tonal fill; arrow
 * keys move the choice and focus together (roving tabindex), as radios do.
 */
export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onValueChange,
  disabled = false,
  className,
}: SegmentedControlProps<T>) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const checkedIndex = options.findIndex((option) => option.value === value);

  const move = (from: number, step: number) => {
    const next = (from + step + options.length) % options.length;
    onValueChange(options[next]!.value);
    buttons.current[next]?.focus();
  };

  const onKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    const steps: Record<string, number> = {
      ArrowRight: 1,
      ArrowDown: 1,
      ArrowLeft: -1,
      ArrowUp: -1,
    };
    if (event.key in steps) {
      event.preventDefault();
      move(index, steps[event.key]!);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      move(event.key === "Home" ? 0 : options.length - 1, 0);
    }
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      className={cn(
        "inline-flex max-w-full items-center gap-0.5 rounded-md bg-neutral-bg-muted p-0.5 dark:bg-neutral-fg/[0.06]",
        className,
      )}
    >
      {options.map((option, index) => {
        const checked = option.value === value;
        // With nothing checked, the first segment takes the tab stop.
        const tabbable = checked || (checkedIndex === -1 && index === 0);
        return (
          <button
            key={option.value}
            ref={(node) => {
              buttons.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={tabbable ? 0 : -1}
            disabled={disabled}
            onClick={() => onValueChange(option.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={cn(
              "inline-flex h-6 min-w-0 items-center justify-center gap-1.5 rounded-[5px] px-2.5 text-xs whitespace-nowrap transition-[background-color,color,box-shadow] duration-150 outline-none motion-reduce:transition-none",
              "focus-visible:ring-2 focus-visible:ring-palette-primary disabled:cursor-not-allowed disabled:opacity-60",
              checked
                ? "bg-neutral-bg font-medium text-neutral-fg shadow-[var(--shadow-xs)] dark:bg-neutral-fg/[0.12] dark:shadow-none"
                : "text-neutral-fg-subtle enabled:hover:text-neutral-fg",
            )}
          >
            {option.icon && (
              <span aria-hidden className="flex size-3.5 items-center">
                {option.icon}
              </span>
            )}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
