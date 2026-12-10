import type {
  ColumnAnalysis,
  ColumnType,
  Field,
  FieldSensitivity,
} from "@dashframe/types";
import {
  getFieldSensitivity,
  suggestSensitivityReasons,
} from "@dashframe/types";
import {
  OverlayScrollArea,
  SegmentedControl,
  WorkbenchPaneHeader,
  formatDateValue,
  formatNumeric,
} from "@dashframe/ui";
import { Input, Label } from "@wystack/ui-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/**
 * A value as the grid shows it, short enough for a pane row. Dates arrive as
 * epoch numbers, so the column's type decides how a number reads.
 */
export function formatColumnValue(value: unknown, type?: ColumnType): string {
  if (value === null || value === undefined) return "";
  if (type === "date") return formatDateValue(value) ?? String(value);
  if (typeof value === "number") return formatNumeric(value);
  if (value instanceof Date) return formatDateValue(value) ?? String(value);
  return String(value);
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <dt className="text-[11px] text-neutral-fg-subtle">{label}</dt>
      <dd className="min-w-0 text-xs break-words text-neutral-fg">
        {children}
      </dd>
    </div>
  );
}

/** The analysed range, in the column's own terms, or null when unknown. */
function describeRange(analysis: ColumnAnalysis): string | null {
  switch (analysis.dataType) {
    case "number":
      return `${formatNumeric(analysis.min)} – ${formatNumeric(analysis.max)}`;
    case "date":
      return `${formatDateValue(analysis.minDate) ?? analysis.minDate} – ${
        formatDateValue(analysis.maxDate) ?? analysis.maxDate
      }`;
    case "boolean":
      return `${formatNumeric(analysis.trueCount)} true · ${formatNumeric(
        analysis.falseCount,
      )} false`;
    default:
      return null;
  }
}

const SENSITIVITY_COPY: Record<
  "sensitive" | "likely" | "unclassified" | "cleared",
  { line: string }
> = {
  sensitive: { line: "Restricted by privacy checks." },
  likely: { line: "Restricted until you decide." },
  unclassified: { line: "Restricted until marked safe." },
  cleared: { line: "Not sensitive, so not restricted." },
};

/** The three decisions; "Safe" is the user's word for cleared. */
const SENSITIVITY_OPTIONS = [
  { value: "unclassified", label: "Unclassified" },
  { value: "sensitive", label: "Sensitive" },
  { value: "cleared", label: "Safe" },
] as const satisfies readonly { value: FieldSensitivity; label: string }[];

export interface ColumnInspectorProps {
  field: Field;
  /** Cached profile of the column; absent until the table is analysed. */
  analysis?: ColumnAnalysis;
  /** Distinct values from the preview rows, in the grid's order. */
  sampleValues: string[];
  /** Resolves false when the rename was not saved. */
  onRename: (name: string) => Promise<boolean>;
  onSetSensitivity: (
    sensitivity: FieldSensitivity,
    reasons?: string[],
  ) => Promise<void> | void;
}

/**
 * The right pane of a data source: what one column is and how it may be used.
 * Sensitivity is decided here, on the one column in view, rather than flagged
 * on every column of the grid.
 */
export function ColumnInspector({
  field,
  analysis,
  sampleValues,
  onRename,
  onSetSensitivity,
}: ColumnInspectorProps) {
  const nameId = useId();
  const [name, setName] = useState(field.name);
  const [shownSavedName, setShownSavedName] = useState(field.name);
  // Escape blurs the field before its reset re-renders, so the blur's commit
  // would still see the edit; the flag tells it to save nothing.
  const cancelledRef = useRef(false);
  // A rename from elsewhere replaces what the field shows, so leaving the
  // field untouched never writes the old name back.
  if (shownSavedName !== field.name) {
    setShownSavedName(field.name);
    setName(field.name);
  }
  const commitName = async () => {
    if (cancelledRef.current) {
      cancelledRef.current = false;
      return;
    }
    const next = name.trim();
    if (!next || next === field.name) {
      setName(field.name);
      return;
    }
    if (!(await onRename(next))) setName(field.name);
  };

  const [pendingSensitivity, setPendingSensitivity] = useState<{
    fieldId: string;
    value: FieldSensitivity;
  } | null>(null);
  const fieldIdRef = useRef(field.id);
  const mountedRef = useRef(true);
  const savingSensitivityRef = useRef(false);
  const queuedSensitivityRef = useRef<{
    fieldId: string;
    value: FieldSensitivity;
    reasons?: string[];
  } | null>(null);

  useEffect(() => {
    fieldIdRef.current = field.id;
  }, [field.id]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const sensitivity = getFieldSensitivity(field);
  const activeSensitivity =
    pendingSensitivity?.fieldId === field.id
      ? pendingSensitivity.value
      : sensitivity;
  const suggestedReasons =
    activeSensitivity === "unclassified"
      ? suggestSensitivityReasons({ name: field.name, analysis })
      : [];
  const sensitivityState =
    activeSensitivity === "unclassified" && suggestedReasons.length > 0
      ? "likely"
      : activeSensitivity;
  const copy = SENSITIVITY_COPY[sensitivityState];
  let reason: string | undefined;
  if (sensitivityState === "likely") reason = suggestedReasons.join("; ");
  else if (activeSensitivity === "sensitive") reason = field.sensitivityReason;

  // Serialize rapid keyboard/click changes so the latest choice is always
  // persisted rather than dropped while an earlier save is still in flight.
  const handleSensitivityChange = (next: FieldSensitivity) => {
    if (next === activeSensitivity) return;
    const requestFieldId = field.id;
    const reasons =
      next === "sensitive" && sensitivityState === "likely"
        ? suggestedReasons
        : undefined;
    setPendingSensitivity({ fieldId: requestFieldId, value: next });
    queuedSensitivityRef.current = {
      fieldId: requestFieldId,
      value: next,
      reasons,
    };
    if (savingSensitivityRef.current) return;
    savingSensitivityRef.current = true;
    void (async () => {
      let lastFieldId = requestFieldId;
      try {
        while (queuedSensitivityRef.current) {
          const req = queuedSensitivityRef.current;
          queuedSensitivityRef.current = null;
          if (req.fieldId !== fieldIdRef.current) continue;
          lastFieldId = req.fieldId;
          await onSetSensitivity(req.value, req.reasons);
        }
      } finally {
        savingSensitivityRef.current = false;
        if (mountedRef.current) {
          setPendingSensitivity((cur) =>
            cur && cur.fieldId === lastFieldId ? null : cur,
          );
        }
      }
    })();
  };
  const range = analysis ? describeRange(analysis) : null;
  const sourceColumn =
    field.columnName && field.columnName !== field.name
      ? field.columnName
      : null;

  return (
    <div className="flex h-full flex-col bg-neutral-bg text-xs">
      <WorkbenchPaneHeader title="Column">{null}</WorkbenchPaneHeader>
      <OverlayScrollArea className="min-h-0 flex-1">
        <div className="space-y-4 px-3.5 pb-4">
          <div className="space-y-1">
            <Label htmlFor={nameId} className="text-[11px] font-normal">
              Display name
            </Label>
            <Input
              id={nameId}
              size="sm"
              value={name}
              onChange={(event) => setName(event.target.value)}
              onBlur={() => void commitName()}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") {
                  cancelledRef.current = true;
                  setName(field.name);
                  event.currentTarget.blur();
                }
              }}
            />
          </div>

          <dl className="space-y-4">
            <Row label="Type">
              <span className="capitalize">{field.type}</span>
              {sourceColumn && (
                <span className="text-neutral-fg-subtle">
                  {" "}
                  · from <span className="font-mono">{sourceColumn}</span>
                </span>
              )}
            </Row>

            <Row label="Sensitivity">
              <span className="block space-y-1.5">
                <SegmentedControl
                  label="Sensitivity"
                  value={activeSensitivity}
                  options={SENSITIVITY_OPTIONS}
                  onValueChange={handleSensitivityChange}
                />
                <span className="block text-neutral-fg-subtle">
                  {sensitivityState === "likely" && (
                    <span className="mr-1 inline-flex items-center gap-1 font-medium text-neutral-fg">
                      <span
                        aria-hidden
                        className="size-1.5 rounded-full bg-palette-warning"
                      />
                      Likely sensitive.
                    </span>
                  )}
                  {reason ? `${reason}. ` : ""}
                  {copy.line}
                </span>
              </span>
            </Row>

            {analysis && (
              <Row label="Empty values">
                {formatNumeric(analysis.nullCount)}
              </Row>
            )}
            {analysis && (
              <Row label="Distinct values">
                {formatNumeric(analysis.cardinality)}
              </Row>
            )}
            {range && <Row label="Range">{range}</Row>}

            {sampleValues.length > 0 && (
              <Row label="Sample">
                <span className="flex flex-wrap gap-1">
                  {sampleValues.map((value) => (
                    <span
                      key={value}
                      className="max-w-full truncate rounded bg-neutral-bg-subtle px-1.5 py-0.5 font-mono text-[11px]"
                      title={value}
                    >
                      {value}
                    </span>
                  ))}
                </span>
              </Row>
            )}
          </dl>
        </div>
      </OverlayScrollArea>
    </div>
  );
}
