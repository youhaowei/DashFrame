import { useChartEngine } from "@/components/providers/ChartEngineProvider";
import { quoteIdentifier } from "@dashframe/engine";
import {
  isSeriesHex,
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
  onChange,
}: {
  frameId: string;
  column: string;
  entries: VisualizationEncoding["seriesColors"];
  onChange: (value: string, color?: SeriesColor) => void;
}) {
  const { connector } = useChartEngine();
  const [values, setValues] = useState<{ value: string; label: string }[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!connector) return;
    let disposed = false;
    const field = quoteIdentifier(column);
    connector
      .query({
        type: "arrow",
        sql: `SELECT DISTINCT ${field} AS val FROM ${quoteIdentifier(frameId)} WHERE ${field} IS NOT NULL ORDER BY ${field} LIMIT ${limit + 1}`,
      })
      .then((table) => {
        // Use the same Arrow values as the marks. JSON can narrow large integers.
        const rows = (table as { toArray(): { val: unknown }[] }).toArray();
        if (!disposed)
          setValues(
            rows.map(({ val }) =>
              val instanceof Date
                ? {
                    value: String(val.getTime()),
                    label: val.toISOString().replace(/T00:00:00\.000Z$/, ""),
                  }
                : { value: String(val), label: String(val) || "(Empty)" },
            ),
          );
      })
      .catch(() => {
        if (!disposed) setFailed(true);
      });
    return () => {
      disposed = true;
    };
  }, [connector, column, frameId, attempt]);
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
  return (
    <div className="mt-3 space-y-1.5">
      <div className="text-neutral-fg-subtle">
        Series colors{values.length > limit && " · First 20 values"}
      </div>
      {values.slice(0, limit).map(({ value, label }, index) => {
        const color = entries?.find((item) => item.value === value)?.color;
        const custom = isSeriesHex(color) ? color : undefined;
        return (
          <div key={value} className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate" title={label}>
              {label}
            </span>
            <ColorPicker
              label={label}
              color={color}
              index={index}
              onCommit={(hex) => onChange(value, hex)}
            />
            <select
              className="w-28 min-w-0 max-w-1/2 rounded-md border border-neutral-border bg-neutral-bg px-1 py-1 text-xs"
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
          </div>
        );
      })}
    </div>
  );
}
