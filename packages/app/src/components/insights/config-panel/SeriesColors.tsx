import { useChartEngine } from "@/components/providers/ChartEngineProvider";
import { quoteIdentifier } from "@dashframe/engine";
import type { VisualizationEncoding, SeriesColor } from "@dashframe/types";
import { useEffect, useState } from "react";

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
      {values.slice(0, limit).map(({ value, label }) => {
        const color = entries?.find((item) => item.value === value)?.color;
        const slot = color === "neutral" ? "neutral" : color?.at(-1);
        const paint = color?.startsWith("tone-")
          ? `var(--dashframe-${color})`
          : color && `var(--dashframe-series-${slot})`;

        return (
          <label key={value} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate" title={label}>
              {label}
            </span>
            <svg aria-hidden="true" width="12" height="12">
              <rect
                x="1"
                y="1"
                width="10"
                height="10"
                rx="2"
                fill={paint ?? "none"}
                fillOpacity={color?.startsWith("soft") ? 0.2 : 1}
                stroke={paint ?? "var(--neutral-border)"}
              />
            </svg>
            <select
              className="w-24 rounded-md border border-neutral-border bg-neutral-bg px-1 py-1 text-xs"
              aria-label={`Color for ${label}`}
              value={color ?? ""}
              onChange={(event) =>
                onChange(
                  value,
                  (event.target.value || undefined) as SeriesColor | undefined,
                )
              }
            >
              <option value="">Default</option>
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
              {names.map((name, i) => (
                <optgroup key={name} label={name + " · darkest to lightest"}>
                  {[1, 2, 3, 4].map((tone) => (
                    <option key={tone} value={`tone-${i + 1}-${tone}`}>
                      {name} {tone}
                    </option>
                  ))}
                </optgroup>
              ))}
              <option value="neutral">Neutral</option>
            </select>
          </label>
        );
      })}
    </div>
  );
}
