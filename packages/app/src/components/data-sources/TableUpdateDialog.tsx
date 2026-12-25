import { ColumnAccessRow } from "@/components/column-reviews/ColumnAccessRow";
import { useTableUpdateStore } from "@/lib/stores";
import type { TableUpdateRequest } from "@/lib/stores/table-update-store";
import {
  chartsUsingColumns,
  type ReadableColumn,
  type TableUpdatePlan,
} from "@/lib/table-update";
import { useArtifactList } from "@/data/artifact-lists";
import { api } from "@dashframe/convex-backend/api";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from "@wystack/ui-react";
import { useState } from "react";

/**
 * What a file would change in tables that exist, and the person's answer.
 * Rendered once at the root. An alert dialog, so a click outside never answers.
 */
export function TableUpdateDialog() {
  const { request, answer } = useTableUpdateStore();
  if (!request) return null;
  return (
    <AlertDialog open onOpenChange={(open) => !open && answer(null)}>
      <AlertDialogContent className="flex max-h-[85vh] max-w-[calc(100%-2rem)] flex-col rounded-[var(--surface-radius)] border-0 shadow-[var(--shadow-lg)] sm:max-w-xl sm:rounded-[var(--surface-radius)]">
        <UpdateForm request={request} />
      </AlertDialogContent>
    </AlertDialog>
  );
}

function titleOf({ fileName, plans, canAddAsNew }: TableUpdateRequest) {
  const name = plans[0]!.table.name;
  if (canAddAsNew) return `Is ${fileName} a newer version of ${name}?`;
  return plans.length === 1
    ? `Update ${name} with ${fileName}?`
    : `Update ${plans.length} tables with ${fileName}?`;
}

function UpdateForm({ request }: { request: TableUpdateRequest }) {
  const { plans, canAddAsNew } = request;
  const answer = useTableUpdateStore((state) => state.answer);
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const readable = plans.flatMap((plan) => plan.readable);
  const isKept = ({ field, warning }: ReadableColumn) =>
    choices[field.id] ?? warning === undefined;

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{titleOf(request)}</AlertDialogTitle>
        <AlertDialogDescription>
          {canAddAsNew && "It has the same columns. "}
          The file&apos;s rows replace the current ones, and dashboards show the
          new data.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <div className="min-h-0 space-y-4 overflow-y-auto text-sm">
        {plans.map((plan) => (
          <Changes
            key={plan.table.id}
            plan={plan}
            showName={plans.length > 1}
          />
        ))}
        {plans
          .filter((plan) => plan.readable.length > 0)
          .map((plan) => (
            <ReadableColumns
              key={plan.table.id}
              plan={plan}
              showName={plans.length > 1}
              isKept={isKept}
              onKeptChange={(fieldId, kept) =>
                setChoices((current) => ({ ...current, [fieldId]: kept }))
              }
            />
          ))}
      </div>
      <AlertDialogFooter className="gap-2 sm:space-x-0">
        <Button label="Cancel" variant="outline" onClick={() => answer(null)} />
        {canAddAsNew && (
          <Button
            label="Add as a new table"
            variant="outline"
            onClick={() => answer({ kind: "add" })}
          />
        )}
        <Button
          label={plans.length === 1 ? "Update table" : "Update tables"}
          onClick={() =>
            answer({
              kind: "update",
              keepCleared: new Set(
                readable.filter(isKept).map(({ field }) => field.id),
              ),
            })
          }
        />
      </AlertDialogFooter>
    </>
  );
}

function ReadableColumns({
  plan: { table, readable },
  showName,
  isKept,
  onKeptChange,
}: {
  plan: TableUpdatePlan;
  showName: boolean;
  isKept: (column: ReadableColumn) => boolean;
  onKeptChange: (fieldId: string, kept: boolean) => void;
}) {
  const headingId = `table-update-access-${table.id}`;
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} className="px-2 font-medium">
        Agents may keep reading{showName && ` in ${table.name}`}
      </h3>
      <ul className="mt-1">
        {readable.map((column) => (
          <ColumnAccessRow
            key={column.field.id}
            field={column.field}
            values={column.values}
            warning={column.warning}
            allowed={isKept(column)}
            onAllowedChange={(kept) => onKeptChange(column.field.id, kept)}
          />
        ))}
      </ul>
    </section>
  );
}

const SHOWN_CHARTS = 5;

/** Which charts lose a column they need, so the person can stop here. */
function AffectedCharts({
  table,
  missing,
}: Pick<TableUpdatePlan, "table" | "missing">) {
  const insights = useArtifactList({ query: api.app.listInsights, args: {} });
  const charts = useArtifactList({
    query: api.app.listVisualizations,
    args: {},
  });
  const tables = useArtifactList({ query: api.app.listDataTables, args: {} });
  if (
    insights.status !== "success" ||
    charts.status !== "success" ||
    tables.status !== "success"
  )
    return `Charts that use ${missing.length === 1 ? "it" : "them"} will stop working.`;
  const names = chartsUsingColumns(
    table,
    missing,
    insights.data,
    charts.data,
    tables.data,
  );
  if (names.length === 0)
    return `No charts use ${missing.length === 1 ? "it" : "them"}.`;
  const more = names.length - SHOWN_CHARTS;
  return (
    <>
      {names.length === 1 ? "This chart" : "These charts"} will stop working
      until you change {names.length === 1 ? "it" : "them"}:{" "}
      <span className="font-medium">
        {names.slice(0, SHOWN_CHARTS).join(", ")}
      </span>
      {more > 0 && ` and ${more} more`}.
    </>
  );
}

function Changes({
  plan: { table, rowsBefore, rowsAfter, missing, added },
  showName,
}: {
  plan: TableUpdatePlan;
  showName: boolean;
}) {
  return (
    <section className="space-y-1 rounded-[var(--inner-radius)] bg-neutral-bg-subtle px-3 py-2">
      {showName && <h3 className="font-medium">{table.name}</h3>}
      <p className="tabular-nums">
        {rowsBefore !== undefined &&
          `${rowsBefore.toLocaleString()} rows now, `}
        {rowsAfter.toLocaleString()} in the file
      </p>
      {missing.length > 0 && (
        <p className="flex items-baseline gap-1.5">
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full bg-palette-danger"
          />
          <span>
            Not in the file: {missing.map(({ name }) => name).join(", ")}.{" "}
            <AffectedCharts table={table} missing={missing} />
          </span>
        </p>
      )}
      {added.length > 0 && (
        <p>
          New: {added.join(", ")}. Agents can&apos;t read{" "}
          {added.length === 1 ? "it" : "them"} until you allow it.
        </p>
      )}
    </section>
  );
}
