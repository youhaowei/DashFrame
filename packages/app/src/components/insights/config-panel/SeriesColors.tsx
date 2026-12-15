import { useChartEngine } from "@/components/providers/ChartEngineProvider";
import { ArrowDown, ArrowUp } from "lucide-react";
import { quoteIdentifier, quoteLiteral } from "@dashframe/engine";
import {
  isSeriesCategory,
  isSeriesHex,
  orderSeries,
  type VisualizationEncoding,
  type SeriesColor,
} from "@dashframe/types";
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

function ColorPicker({
  label,
  color,
  index,
  onCommit,
}: {
  label: string;
  color?: SeriesColor;
  index: number;
  onCommit: (hex: `#${string}`) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const initial = useRef<string>(undefined);
  const [preview, setPreview] = useState<string>();
  const custom = isSeriesHex(color) ? color : undefined;
  const slot =
    color === "neutral"
      ? "neutral"
      : (color?.at(-1) ?? (index % names.length) + 1);
  const token = `--dashframe-series-${slot}`;
  const paint = preview ?? custom ?? (color ? `var(${token})` : undefined);

  // Resolve the current theme at activation, including clicks without focus.
  function initialize(picker: HTMLInputElement) {
    const hex =
      custom ?? getComputedStyle(picker).getPropertyValue(token).trim();
    if (isSeriesHex(hex)) picker.value = hex;
    initial.current = picker.value;
  }

  // React's onChange includes every input event during a drag. Only the
  // browser's native change should save the encoding and requery the chart.
  useEffect(() => {
    const picker = input.current!;
    const commit = () => {
      setPreview(undefined);
      if (isSeriesHex(picker.value)) onCommit(picker.value);
    };
    picker.addEventListener("change", commit);
    return () => picker.removeEventListener("change", commit);
  }, [onCommit]);

  return (
    <label className="relative grid size-6 shrink-0 place-items-center rounded-md hover:bg-neutral-bg-subtle has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1">
      <svg aria-hidden="true" width="18" height="18">
        <rect
          x="1"
          y="1"
          width="16"
          height="16"
          rx="4"
          fill={paint ?? "none"}
          fillOpacity={!preview && color?.startsWith("soft") ? 0.2 : 1}
          stroke={
            preview || custom
              ? "var(--neutral-border)"
              : (paint ?? "var(--neutral-border)")
          }
        />
        {!preview && !color && <path d="M5 9h8M9 5v8" stroke="currentColor" />}
      </svg>
      <input
        type="color"
        className="absolute inset-0 size-full cursor-pointer opacity-0"
        aria-label={`Choose custom ${label} color`}
        title={custom ?? "Choose custom color"}
        ref={input}
        defaultValue={custom}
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
  );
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
      <p>
        Couldn’t load series colors.{" "}
        <button
          type="button"
          className="underline"
          onClick={() => {
            setFailed(false);
            retry((n) => n + 1);
          }}
        >
          Retry
        </button>
      </p>
    );
  if (!values?.length) return null;
  const visible = orderSeries(
    values,
    categorical ? seriesOrder : undefined,
    (row) => row.value,
  ).slice(0, limit);
  function move(index: number, by: number) {
    // Swap only the visible pair, retaining positions of filtered-out values.
    const next = [
      ...new Set([...(seriesOrder ?? []), ...visible.map((row) => row.value)]),
    ];
    const from = next.indexOf(visible[index]!.value);
    const to = next.indexOf(visible[index + by]!.value);
    [next[from], next[to]] = [next[to]!, next[from]!];
    onOrderChange(next);
  }
  return (
    <div className="mt-3 space-y-1.5">
      <div className="flex items-center justify-between gap-1 text-neutral-fg-subtle">
        <span>
          Series colors{values.length > limit && " · First 20 values"}
        </span>
        {!!seriesOrder?.length && (
          <button
            type="button"
            className="shrink-0 rounded px-1 py-0.5 hover:bg-neutral-bg-subtle hover:text-neutral-fg"
            onClick={() => onOrderChange([])}
          >
            Reset order
          </button>
        )}
      </div>
      {visible.map(({ value, label, paletteIndex }, index) => {
        const color = entries?.find((item) => item.value === value)?.color;
        const custom = isSeriesHex(color) ? color : undefined;
        return (
          <div key={value} className="flex min-w-0 items-center gap-1">
            <span
              className="line-clamp-2 min-w-0 flex-1 leading-4 wrap-anywhere"
              title={label}
            >
              {label}
            </span>
            <ColorPicker
              label={label}
              color={color}
              index={paletteIndex}
              onCommit={(hex) => onChange(value, hex)}
            />
            <select
              className="w-20 min-w-0 max-w-2/5 rounded-md border border-neutral-border bg-neutral-bg px-1 py-1 text-xs"
              aria-label={`Color for ${label}`}
              title={custom}
              value={color ?? ""}
              onChange={(event) =>
                onChange(
                  value,
                  (event.target.value || undefined) as SeriesColor | undefined,
                )
              }
            >
              <option value="">Default</option>
              {custom && <option value={custom}>Custom</option>}
              {["solid", "soft"].map((style) => (
                <optgroup
                  key={style}
                  label={style === "solid" ? "Solid" : "Soft"}
                >
                  {names.map((name, i) => (
                    <option key={name} value={`${style}-${i + 1}`}>
                      {style === "soft" ? "Soft " : ""}
                      {name}
                    </option>
                  ))}
                </optgroup>
              ))}
              <option value="neutral">Neutral</option>
            </select>
            {categorical && (
              <div className="flex shrink-0">
                {([-1, 1] as const).map((by) => {
                  const Icon = by < 0 ? ArrowUp : ArrowDown;
                  const action = `Move ${label} ${by < 0 ? "up" : "down"}`;
                  return (
                    <button
                      key={by}
                      type="button"
                      aria-label={action}
                      title={action}
                      className="grid size-6 place-items-center rounded text-neutral-fg-subtle transition-colors enabled:hover:bg-neutral-bg-subtle enabled:hover:text-neutral-fg disabled:opacity-30"
                      disabled={!visible[index + by]}
                      onClick={() => move(index, by)}
                    >
                      <Icon aria-hidden className="size-3.5" />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
