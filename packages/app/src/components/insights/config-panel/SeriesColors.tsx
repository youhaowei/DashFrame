import { useChartEngine } from "@/components/providers/ChartEngineProvider";
import { quoteIdentifier, quoteLiteral } from "@dashframe/engine";
import {
  isSeriesCategory,
  isSeriesHex,
  orderSeries,
  type SeriesColor,
  type VisualizationEncoding,
} from "@dashframe/types";
import {
  SortableList,
  WorkbenchChip,
  type SortableListItem,
} from "@dashframe/ui";
import {
  Button,
  buttonVariants,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Separator,
} from "@wystack/ui-react";
import { PaletteIcon, ResetIcon } from "@wystack/ui-react/icons";
import { useEffect, useRef, useState } from "react";

const names = [
  "Blue",
  "Orange",
  "Aqua",
  "Yellow",
  "Pink",
  "Green",
  "Violet",
  "Red",
];
const limit = 20;

/** The theme token a palette color, or a series' default slot, paints with. */
function themeToken(color: SeriesColor | undefined, index: number) {
  if (color === "neutral") return "--dashframe-series-neutral";
  const slot = color && !isSeriesHex(color) ? color.at(-1) : undefined;
  return `--dashframe-series-${slot ?? (index % names.length) + 1}`;
}

/** Draws a color the way the chart does: soft is a faint fill in a full outline. */
function Swatch({
  paint,
  soft = false,
  className,
}: {
  paint: string;
  soft?: boolean;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 14 14"
      className={cn("size-3.5 shrink-0", className)}
    >
      <rect
        x="0.75"
        y="0.75"
        width="12.5"
        height="12.5"
        rx="3"
        fill={paint}
        fillOpacity={soft ? 0.2 : 1}
        stroke={soft ? paint : "var(--neutral-border)"}
        strokeWidth={soft ? 1.5 : 0.5}
      />
    </svg>
  );
}

function PaletteSwatch({
  name,
  value,
  current,
  index,
  onPick,
}: {
  name: string;
  value: SeriesColor;
  current?: SeriesColor;
  index: number;
  onPick: (color: SeriesColor) => void;
}) {
  return (
    <Button
      label={name}
      iconOnly
      variant="ghost"
      active={current === value}
      className="size-6 p-0 data-active:outline-2 data-active:outline-offset-1 data-active:outline-neutral-fg"
      onClick={() => onPick(value)}
    >
      <Swatch
        paint={`var(${themeToken(value, index)})`}
        soft={value.startsWith("soft")}
      />
    </Button>
  );
}

/**
 * One swatch button per series. The popover holds the theme palette, a
 * custom color and a way back to the series' default slot.
 */
function SeriesColorPicker({
  label,
  color,
  index,
  onChange,
}: {
  label: string;
  color?: SeriesColor;
  index: number;
  onChange: (color?: SeriesColor) => void;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<string>();
  const custom = isSeriesHex(color) ? color : undefined;
  const token = themeToken(color, index);
  const paint = preview ?? custom ?? `var(${token})`;
  const soft = !preview && !!color?.startsWith("soft");

  const initial = useRef<string>(undefined);

  // Start from the color the series shows now, resolved in this theme,
  // including clicks without focus.
  function initialize(picker: HTMLInputElement) {
    const hex =
      custom ?? getComputedStyle(picker).getPropertyValue(token).trim();
    if (isSeriesHex(hex)) picker.value = hex;
    initial.current = picker.value;
  }

  // React's onChange includes every input event during a drag. Only the
  // browser's native change saves the encoding and requeries the chart. The
  // input mounts with the popover, so this listens through its ref.
  function listen(picker: HTMLInputElement | null) {
    if (!picker) return;
    const commit = () => {
      setPreview(undefined);
      if (isSeriesHex(picker.value)) onChange(picker.value);
    };
    picker.addEventListener("change", commit);
    return () => picker.removeEventListener("change", commit);
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setPreview(undefined);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            label={`Color for ${label}`}
            iconOnly
            variant="ghost"
            className="-m-1 size-6 p-0 data-[popup-open]:bg-neutral-bg-emphasis"
          >
            <Swatch paint={paint} soft={soft} />
          </Button>
        }
      />
      <PopoverContent
        align="start"
        className="w-60 space-y-2 p-2 text-xs"
        aria-label={`Color for ${label}`}
      >
        {(["solid", "soft"] as const).map((style) => (
          <div key={style} className="space-y-1">
            <p className="px-0.5 text-[11px] text-neutral-fg-subtle">
              {style === "solid" ? "Solid" : "Soft"}
            </p>
            <div className="grid grid-cols-8 gap-1">
              {names.map((name, i) => (
                <PaletteSwatch
                  key={name}
                  name={style === "soft" ? `Soft ${name}` : name}
                  value={`${style}-${(i + 1) as 1}`}
                  current={color}
                  index={index}
                  onPick={onChange}
                />
              ))}
            </div>
          </div>
        ))}
        <div className="flex items-center gap-1">
          <PaletteSwatch
            name="Neutral"
            value="neutral"
            current={color}
            index={index}
            onPick={onChange}
          />
          <label
            data-active={custom ? "" : undefined}
            className={cn(
              buttonVariants({ variant: "ghost", size: "xs" }),
              "relative h-6 cursor-pointer gap-1.5 px-1.5 text-xs has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-neutral-ring",
              custom && "bg-palette-primary/15",
            )}
          >
            {preview || custom ? (
              <Swatch paint={preview ?? custom!} />
            ) : (
              <PaletteIcon aria-hidden className="size-3.5" />
            )}
            {custom && !preview ? custom.toUpperCase() : "Custom…"}
            <input
              type="color"
              className="absolute inset-0 size-full cursor-pointer opacity-0"
              aria-label={`Custom color for ${label}`}
              defaultValue={custom}
              ref={listen}
              onFocus={({ currentTarget }) => initialize(currentTarget)}
              onClick={({ currentTarget }) => initialize(currentTarget)}
              onInput={({ currentTarget }) =>
                setPreview(
                  currentTarget.value === initial.current
                    ? undefined
                    : currentTarget.value,
                )
              }
            />
          </label>
        </div>
        <Separator />
        <Button
          label="Reset to default"
          variant="ghost"
          icon={ResetIcon}
          disabled={!color}
          className="h-6 w-full justify-start gap-1.5 px-1.5 text-xs [&_svg]:size-3.5"
          onClick={() => onChange(undefined)}
        />
      </PopoverContent>
    </Popover>
  );
}

interface SeriesRow extends SortableListItem {
  value: string;
  label: string;
  paletteIndex: number;
}

/** Reorders the visible series, keeping saved values outside them in place. */
function reorderVisible(
  saved: string[] | undefined,
  before: string[],
  after: string[],
) {
  const next = [...new Set([...(saved ?? []), ...before])];
  const slots = before
    .map((value) => next.indexOf(value))
    .sort((a, b) => a - b);
  slots.forEach((slot, i) => {
    next[slot] = after[i]!;
  });
  return next;
}

export function SeriesColors({
  frameId,
  column,
  entries,
  seriesOrder,
  onOrderChange,
  onChange,
}: {
  frameId: string;
  column: string;
  entries: VisualizationEncoding["seriesColors"];
  seriesOrder?: string[];
  onOrderChange: (order: string[]) => void;
  onChange: (value: string, color?: SeriesColor) => void;
}) {
  const { connector } = useChartEngine();
  const [values, setValues] =
    useState<{ value: string; label: string; paletteIndex: number }[]>();
  const [categorical, setCategorical] = useState(false);
  // A saved order may name categories beyond the first page. Bring these
  // into the bounded query before applying the panel's display limit.
  const priority =
    values && values.length > limit && seriesOrder?.length
      ? seriesOrder.map(quoteLiteral).join(", ")
      : undefined;
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!connector) return;
    let disposed = false;
    const field = quoteIdentifier(column);
    const categories = `SELECT DISTINCT ${field} AS val FROM ${quoteIdentifier(frameId)} WHERE ${field} IS NOT NULL`;
    // When prioritizing values beyond the first page, rank the full domain before LIMIT.
    const query = priority
      ? `SELECT val, row_number() OVER (ORDER BY val) - 1 AS palette_index FROM (${categories})
         ORDER BY list_position([${priority}], CAST(val AS VARCHAR)) NULLS LAST, val`
      : `${categories} ORDER BY val`;
    connector
      .query({
        type: "arrow",
        sql: `${query} LIMIT ${limit + 1}`,
      })
      .then((table) => {
        // Use the same Arrow values as the marks. JSON can narrow large integers.
        const rows = (
          table as { toArray(): { val: unknown; palette_index?: bigint }[] }
        ).toArray();
        if (disposed) return;
        setCategorical(rows.every(({ val }) => isSeriesCategory(val)));
        setValues(
          rows.map(({ val, palette_index }, index) => ({
            paletteIndex: Number(palette_index ?? index),
            value: String(val instanceof Date ? val.getTime() : val),
            label:
              val instanceof Date
                ? val.toISOString().replace(/T00:00:00\.000Z$/, "")
                : String(val) || "(Empty)",
          })),
        );
      })
      .catch(() => {
        if (!disposed) setFailed(true);
      });
    return () => {
      disposed = true;
    };
  }, [connector, column, frameId, attempt, priority]);
  if (failed)
    return (
      <p className="mt-3 flex items-center gap-1 text-neutral-fg-subtle">
        Couldn’t load series colors.
        <Button
          label="Retry"
          variant="ghost"
          className="h-6 px-1.5 text-xs"
          onClick={() => {
            setFailed(false);
            retry((n) => n + 1);
          }}
        />
      </p>
    );
  if (!values?.length) return null;
  const visible: SeriesRow[] = orderSeries(
    values,
    categorical ? seriesOrder : undefined,
    (row) => row.value,
  )
    .slice(0, limit)
    // Prefix drag ids: SortableList treats an empty id ("(Empty)") as no drag.
    .map((row) => ({
      ...row,
      id: `series:${row.value}`,
      disabled: !categorical,
    }));
  return (
    <div className="mt-3 space-y-1.5">
      <div className="flex h-6 items-center justify-between gap-1 text-neutral-fg-subtle">
        <span>
          Series colors{values.length > limit && " · First 20 values"}
        </span>
        {!!seriesOrder?.length && (
          <Button
            label="Reset order"
            variant="ghost"
            className="h-6 shrink-0 px-1.5 text-xs text-neutral-fg-subtle"
            onClick={() => onOrderChange([])}
          />
        )}
      </div>
      <SortableList
        items={visible}
        gap={2}
        unstyledItems
        onReorder={(rows) =>
          onOrderChange(
            reorderVisible(
              seriesOrder,
              visible.map((row) => row.value),
              rows.map((row) => row.value),
            ),
          )
        }
        renderItem={(
          { value, label, paletteIndex },
          _index,
          { dragHandle },
        ) => (
          <WorkbenchChip
            dragHandle={dragHandle}
            icon={
              <SeriesColorPicker
                label={label}
                color={entries?.find((item) => item.value === value)?.color}
                index={paletteIndex}
                onChange={(color) => onChange(value, color)}
              />
            }
            content={
              <span
                className="min-w-0 flex-1 truncate leading-4 text-neutral-fg"
                title={label}
              >
                {label}
              </span>
            }
          />
        )}
      />
    </div>
  );
}
