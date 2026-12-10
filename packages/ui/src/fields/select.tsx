"use client";

import {
  cn,
  Field,
  FieldLabel,
  SelectContent,
  SelectItem,
  Select as SelectPrimitive,
  SelectTrigger,
  SelectValue,
} from "@wystack/ui-react";
import { CloseIcon } from "@wystack/ui-react/icons";

interface SelectOption {
  label: string;
  value: string;
  description?: string;
  icon?: React.ComponentType<{ className?: string }>;
  disabled?: boolean;
}

interface SelectProps {
  label?: string;
  /** Accessible name for the trigger when the visual label is elsewhere. */
  ariaLabel?: string;
  /** Optional React node to render alongside the label (e.g., warning badges, help icons) */
  labelAddon?: React.ReactNode;
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  className?: string;
  onClear?: () => void;
  disabled?: boolean;
  /** Error message to display below the field */
  error?: string;
  /**
   * `stacked` puts the label above the control. `inline` sets a short fixed
   * label (X, Y, Color) in a 72px column beside a compact control, so a group
   * of them lines up as one grid; clearing moves into the control as an ×.
   */
  layout?: "stacked" | "inline";
}

export function Select({
  label,
  ariaLabel,
  labelAddon,
  value,
  onChange,
  options,
  placeholder = "Select an option...",
  className,
  onClear,
  error,
  disabled = false,
  layout = "stacked",
}: SelectProps) {
  const selectedOption = options.find((option) => option.value === value);
  const items = options.map((option) => ({
    label: option.label,
    value: option.value,
  }));
  const clearable = Boolean(onClear && value && !disabled);
  const clearLabel = `Clear ${label ?? ariaLabel ?? "selection"}`;

  if (layout === "inline") {
    return (
      <Field className={cn("contents", className)}>
        <FieldLabel
          title={label}
          className="min-w-0 truncate text-[11px] leading-7 font-medium text-neutral-fg-subtle"
        >
          {label}
        </FieldLabel>
        <div className="min-w-0 space-y-1">
          <div className="relative min-w-0">
            <SelectPrimitive
              items={items}
              value={value}
              disabled={disabled}
              onValueChange={(v) => onChange(typeof v === "string" ? v : "")}
            >
              <SelectTrigger
                size="sm"
                aria-label={ariaLabel ?? label}
                className={cn(
                  "h-7 w-full min-w-0 text-xs",
                  clearable && "pr-12",
                  error &&
                    "ring-1 ring-palette-danger focus-visible:ring-palette-danger data-[placeholder]:not-focus-visible:outline-palette-danger",
                )}
              >
                <SelectValue
                  placeholder={placeholder}
                  className="min-w-0 truncate"
                >
                  {selectedOption ? (
                    <span className="block min-w-0 truncate">
                      {selectedOption.label}
                    </span>
                  ) : undefined}
                </SelectValue>
              </SelectTrigger>
              <SelectOptions options={options} />
            </SelectPrimitive>
            {clearable && (
              // A sibling of the trigger, not inside it, so clearing never
              // opens the list.
              <button
                type="button"
                aria-label={clearLabel}
                title={clearLabel}
                className="absolute top-1/2 right-7 grid size-5 -translate-y-1/2 place-items-center rounded text-neutral-fg-subtle transition-colors hover:bg-neutral-bg-emphasis hover:text-neutral-fg focus-visible:ring-2 focus-visible:ring-neutral-ring focus-visible:outline-none"
                onClick={onClear}
              >
                <CloseIcon aria-hidden className="size-3" />
              </button>
            )}
          </div>
          {labelAddon && (
            <div className="flex flex-wrap gap-1">{labelAddon}</div>
          )}
          {error && <p className="text-[11px] text-palette-danger">{error}</p>}
        </div>
      </Field>
    );
  }

  return (
    <Field className={cn("min-w-0", className)}>
      {(label || labelAddon) && (
        <div className="flex items-center justify-between gap-2">
          {label && <FieldLabel>{label}</FieldLabel>}
          <span className="flex items-center gap-1.5">
            {clearable && (
              <button
                type="button"
                aria-label={clearLabel}
                className="rounded-sm text-[11px] text-neutral-fg-subtle underline-offset-2 hover:text-neutral-fg hover:underline focus-visible:ring-2 focus-visible:ring-neutral-ring focus-visible:outline-none"
                onClick={onClear}
              >
                Clear
              </button>
            )}
            {labelAddon}
          </span>
        </div>
      )}
      <SelectPrimitive
        items={items}
        value={value}
        disabled={disabled}
        onValueChange={(v) => onChange(typeof v === "string" ? v : "")}
      >
        <SelectTrigger
          aria-label={ariaLabel ?? label}
          className={cn(
            "min-w-0 w-full",
            // The well has no border: an error colors its ring, or the
            // dashed outline an empty trigger shows instead.
            error &&
              "ring-1 ring-palette-danger focus-visible:ring-palette-danger data-[placeholder]:not-focus-visible:outline-palette-danger",
          )}
        >
          <SelectValue placeholder={placeholder} className="min-w-0 truncate">
            {selectedOption ? (
              <span className="block min-w-0 truncate">
                {selectedOption.label}
              </span>
            ) : undefined}
          </SelectValue>
        </SelectTrigger>
        <SelectOptions options={options} />
      </SelectPrimitive>
      {error && <p className="mt-1 text-xs text-palette-danger">{error}</p>}
    </Field>
  );
}

function SelectOptions({ options }: { options: SelectOption[] }) {
  return (
    <SelectContent>
      {options.map((option) => (
        <SelectItem
          key={option.value}
          value={option.value}
          label={option.label}
          disabled={option.disabled}
          className={cn("pr-8 focus:bg-neutral-bg-emphasis")}
        >
          <div className="flex items-start gap-2">
            {option.icon && (
              <option.icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-neutral-fg-subtle" />
            )}
            <div className="flex flex-col gap-0.5">
              <span>{option.label}</span>
              {option.description && (
                <span className="text-[10px] font-normal text-neutral-fg-subtle">
                  {option.description}
                </span>
              )}
            </div>
          </div>
        </SelectItem>
      ))}
    </SelectContent>
  );
}
