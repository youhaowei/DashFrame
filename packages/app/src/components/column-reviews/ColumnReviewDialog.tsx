import { sampleColumnValues } from "@/app/data-sources/[sourceId]/_components/TablePreview";
import { useDataFrameData } from "@/hooks/useDataFrameData";
import {
  classifyUndecidedColumns,
  columnWarnings,
  countColumns,
} from "@/lib/column-sensitivity";
import { api } from "@dashframe/convex-backend/api";
import type { WaitingColumnReview } from "@dashframe/convex-backend/column-reviews";
import { buildSensitivityUpdate } from "@dashframe/types";
import { WorkbenchCheckbox } from "@dashframe/ui";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@wystack/ui-react";
import { useMutation } from "convex/react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  useColumnReviewDialog,
  useWaitingColumnReviews,
} from "./column-reviews";

const SAMPLED_ROWS = 50;
const SHOWN_VALUES = 3;

/**
 * Where a person answers agents that asked to read unclassified columns.
 * Rendered once at the root; one table at a time, the next one following.
 */
export function ColumnReviewDialog() {
  const { open, tableId, close } = useColumnReviewDialog();
  const reviews = useWaitingColumnReviews();
  // Counts answers, so more columns of the same table start a fresh form.
  const [round, setRound] = useState(0);
  const review =
    reviews?.find((entry) => entry.tableId === tableId) ?? reviews?.[0];
  // Close once nothing waits, or the next request would open it unasked.
  const finished = open && reviews?.length === 0;
  useEffect(() => {
    if (finished) close();
  }, [finished, close]);

  return (
    <Dialog
      open={open && review !== undefined}
      onOpenChange={(next) => !next && close()}
    >
      <DialogContent className="flex max-h-[85vh] w-[calc(100%-2rem)] flex-col sm:max-w-xl">
        {review && (
          <ReviewForm
            key={`${review.tableId}:${round}`}
            review={review}
            onLater={close}
            onAnswered={() => setRound((current) => current + 1)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ReviewForm({
  review: latest,
  onLater,
  onAnswered,
}: {
  review: WaitingColumnReview;
  onLater: () => void;
  onAnswered: () => void;
}) {
  // The answer covers what was on screen, not what an agent added since.
  const [review] = useState(latest);
  const { tableId, tableName, fields, requests } = review;
  const commitBatch = useMutation(api.app.commitBatch);
  const preview = useDataFrameData(review.dataFrameId ?? undefined, {
    limit: SAMPLED_ROWS,
  });
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);

  const columns = fields.map((field) => {
    const values = sampleColumnValues(
      preview.data?.rows ?? [],
      field,
      SAMPLED_ROWS,
    );
    const { likelySensitive, unsampled } = columnWarnings(field, values);
    return {
      field,
      values,
      likelySensitive,
      unsampled,
      allowed:
        choices[field.id] ?? (likelySensitive.length === 0 && !unsampled),
    };
  });
  const allowedCount = columns.filter(({ allowed }) => allowed).length;

  const answer = async () => {
    setSaving(true);
    try {
      const changed = await classifyUndecidedColumns(
        commitBatch,
        tableId,
        columns.map(({ field, allowed, likelySensitive }) => ({
          fieldId: field.id,
          updates: allowed
            ? buildSensitivityUpdate("cleared")
            : buildSensitivityUpdate("sensitive", likelySensitive),
        })),
      );
      if (changed < columns.length)
        toast.info(
          `${countColumns(columns.length - changed)} changed meanwhile and kept their mark`,
        );
      else
        toast.success(
          allowedCount
            ? `Agents can now read ${countColumns(allowedCount)} of ${tableName}`
            : `${countColumns(columns.length)} of ${tableName} stay hidden from agents`,
        );
      onAnswered();
    } catch {
      toast.error("Failed to save your answer. Try again.");
      setSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          An agent asks to read {countColumns(fields.length)} of {tableName}
        </DialogTitle>
        <DialogDescription>
          Checked columns are marked Safe. The others are marked Sensitive and
          stay hidden from agents.
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 space-y-3 overflow-y-auto">
        <section
          aria-label="What the agent says it needs them for"
          className="space-y-1 rounded-[var(--inner-radius)] bg-neutral-bg-subtle px-3 py-2 text-sm"
        >
          <p className="text-xs text-neutral-fg-subtle">Reason it gave</p>
          {[...new Set(requests.map(({ reason }) => reason))].map((reason) => (
            <p key={reason} className="break-words whitespace-pre-line">
              {reason}
            </p>
          ))}
        </section>
        {preview.error && (
          <div role="alert" className="flex items-center gap-2 text-sm">
            <span className="flex-1">Couldn't load sample values.</span>
            <Button
              size="sm"
              variant="outline"
              label="Try again"
              onClick={preview.reload}
            />
          </div>
        )}
        <ul>
          {columns.map(
            ({ field, values, likelySensitive, unsampled, allowed }) => (
              <li key={field.id}>
                <label className="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 rounded-md px-2 py-1.5 text-sm transition-colors duration-150 hover:bg-neutral-bg-subtle motion-reduce:transition-none">
                  <WorkbenchCheckbox
                    className="mt-0.5"
                    checked={allowed}
                    disabled={saving}
                    aria-label={`Let agents read ${field.name}`}
                    onCheckedChange={(checked) =>
                      setChoices((current) => ({
                        ...current,
                        [field.id]: checked === true,
                      }))
                    }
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
                    {(likelySensitive.length > 0 || unsampled) && (
                      <span className="flex items-center gap-1.5 text-xs text-neutral-fg-subtle">
                        <span
                          aria-hidden
                          className="size-1.5 shrink-0 rounded-full bg-palette-warning"
                        />
                        {likelySensitive.length > 0 ? (
                          <span>
                            <span className="font-medium text-neutral-fg">
                              Likely sensitive.
                            </span>{" "}
                            {likelySensitive[0]}.
                          </span>
                        ) : (
                          "No values to check. Allow it only if you know what it holds."
                        )}
                      </span>
                    )}
                  </span>
                </label>
              </li>
            ),
          )}
        </ul>
      </div>
      <DialogFooter>
        <Button
          variant="outline"
          label="Not now"
          disabled={saving}
          onClick={onLater}
        />
        <Button
          label={
            allowedCount ? `Allow ${countColumns(allowedCount)}` : "Keep hidden"
          }
          // Values decide which columns start unchecked, so wait for them.
          loading={saving || preview.isLoading}
          onClick={() => void answer()}
        />
      </DialogFooter>
    </>
  );
}
