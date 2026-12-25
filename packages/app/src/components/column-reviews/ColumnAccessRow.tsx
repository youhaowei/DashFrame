import type { Field } from "@dashframe/types";
import { WorkbenchCheckbox } from "@dashframe/ui";

const SHOWN_VALUES = 3;

/** One column a person lets agents read or not, with values to judge it by. */
export function ColumnAccessRow({
  field,
  values,
  allowed,
  disabled,
  warning,
  onAllowedChange,
}: {
  field: Field;
  values: readonly string[];
  allowed: boolean;
  disabled?: boolean;
  /** Why the column deserves a look before it is allowed. */
  warning?: string;
  onAllowedChange: (allowed: boolean) => void;
}) {
  return (
    <li>
      <label className="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 rounded-md px-2 py-1.5 text-sm transition-colors duration-150 hover:bg-neutral-bg-subtle motion-reduce:transition-none">
        <WorkbenchCheckbox
          className="mt-0.5"
          checked={allowed}
          disabled={disabled}
          aria-label={`Let agents read ${field.name}`}
          onCheckedChange={(checked) => onAllowedChange(checked === true)}
        />
        <span className="min-w-0">
          <span className="flex items-baseline gap-2">
            <span className="truncate font-medium" title={field.name}>
              {field.name}
            </span>
            <span className="shrink-0 text-xs text-neutral-fg-subtle">
              {field.type}
            </span>
            <span className="min-w-0 flex-1 truncate text-right text-xs text-neutral-fg-subtle">
              {values.slice(0, SHOWN_VALUES).join(", ")}
            </span>
          </span>
          {warning && (
            <span className="flex items-center gap-1.5 text-xs text-neutral-fg-subtle">
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full bg-palette-warning"
              />
              {warning}
            </span>
          )}
        </span>
      </label>
    </li>
  );
}
