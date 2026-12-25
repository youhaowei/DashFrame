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
import { Button, Input, Label } from "@wystack/ui-react";
import {
  useCallback,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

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

interface SensitivitySaveQueue {
  saving: boolean;
  inFlightValue: FieldSensitivity | null;
  pending: {
    value: FieldSensitivity;
    reasons?: string[];
    save: (
      sensitivity: FieldSensitivity,
      reasons?: string[],
    ) => Promise<void> | void;
  } | null;
  listeners: Set<() => void>;
}

// Keyed by field id so remounting the inspector across column switches shares
// one serialized latest-wins queue per column and never lets an unmounted
// instance overwrite a newer decision.
const sensitivitySaveQueues = new Map<string, SensitivitySaveQueue>();

function notifySensitivityListeners(fieldId: string) {
  const entry = sensitivitySaveQueues.get(fieldId);
  if (!entry) return;
  for (const listener of entry.listeners) listener();
}

function enqueueSensitivitySave(
  fieldId: string,
  value: FieldSensitivity,
  reasons: string[] | undefined,
  save: (
    sensitivity: FieldSensitivity,
    reasons?: string[],
  ) => Promise<void> | void,
) {
  let entry = sensitivitySaveQueues.get(fieldId);
  if (!entry) {
    entry = {
      saving: false,
      inFlightValue: null,
      pending: null,
      listeners: new Set(),
    };
    sensitivitySaveQueues.set(fieldId, entry);
  }
  entry.pending = { value, reasons, save };
  notifySensitivityListeners(fieldId);
  if (entry.saving) return;

  entry.saving = true;
  void (async () => {
    try {
      while (entry.pending) {
        const req = entry.pending;
        entry.pending = null;
        entry.inFlightValue = req.value;
        notifySensitivityListeners(fieldId);
        try {
          await req.save(req.value, req.reasons);
        } catch {
          // Callers report save failures via toast; keep draining any newer
          // queued decision so the control never stalls on an unsaved value.
        }
      }
    } finally {
      entry.saving = false;
      entry.inFlightValue = null;
      notifySensitivityListeners(fieldId);
      if (!entry.pending && entry.listeners.size === 0) {
        sensitivitySaveQueues.delete(fieldId);
      }
    }
  })();
}

function getQueuedSensitivity(fieldId: string): FieldSensitivity | null {
  const entry = sensitivitySaveQueues.get(fieldId);
  if (!entry) return null;
  return entry.pending?.value ?? entry.inFlightValue;
}

export interface ColumnInspectorProps {
  field: Field;
  /** Profile of the column over every row; absent until it is computed. */
  analysis?: ColumnAnalysis;
  /** Why `analysis` is absent: still computing, or it could not be computed. */
  profileStatus?: "idle" | "loading" | "error";
  onRetryProfile?: () => void;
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
  profileStatus = "idle",
  onRetryProfile,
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

  const subscribeQueue = useCallback(
    (onStoreChange: () => void) => {
      let entry = sensitivitySaveQueues.get(field.id);
      if (!entry) {
        entry = {
          saving: false,
          inFlightValue: null,
          pending: null,
          listeners: new Set(),
        };
        sensitivitySaveQueues.set(field.id, entry);
      }
      entry.listeners.add(onStoreChange);
      return () => {
        const current = sensitivitySaveQueues.get(field.id);
        if (!current) return;
        current.listeners.delete(onStoreChange);
        if (
          !current.saving &&
          !current.pending &&
          current.listeners.size === 0
        ) {
          sensitivitySaveQueues.delete(field.id);
        }
      };
    },
    [field.id],
  );
  const queuedSensitivity = useSyncExternalStore(
    subscribeQueue,
    () => getQueuedSensitivity(field.id),
    () => null,
  );

  const sensitivity = getFieldSensitivity(field);
  const activeSensitivity = queuedSensitivity ?? sensitivity;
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

  // Serialize rapid keyboard/click changes per field id so the latest choice
  // always wins, even across column switches that remount this inspector.
  const handleSensitivityChange = (next: FieldSensitivity) => {
    if (next === activeSensitivity) return;
    const reasons =
      next === "sensitive" && sensitivityState === "likely"
        ? suggestedReasons
        : undefined;
    enqueueSensitivitySave(field.id, next, reasons, onSetSensitivity);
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

            {!analysis && profileStatus === "loading" && (
              <Row label="Statistics">
                <span role="status" className="text-neutral-fg-subtle">
                  Calculating…
                </span>
              </Row>
            )}
            {!analysis && profileStatus === "error" && (
              <Row label="Statistics">
                <span role="alert" className="block">
                  Couldn't calculate statistics.
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-1.5"
                  label="Try again"
                  onClick={onRetryProfile}
                />
              </Row>
            )}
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
