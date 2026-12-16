import { getRuntimeConfig, hostHeaders } from "@/data/runtime";
import { DatabaseIcon, ChevronRightIcon } from "@wystack/ui-react/icons";
import { WorkbenchCheckbox } from "@dashframe/ui";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Field as FormField,
  FieldLabel,
  Input,
  Textarea,
} from "@wystack/ui-react";
import { useId, useState } from "react";
import type { DataPickerContentProps } from "./DataPickerContent";

type Field = {
  name: string;
  type: string;
  sample: string | null;
  selected?: boolean;
  isNew?: boolean;
  previousType?: string;
};
type Review = { columns: Field[]; signature: string; previous?: string };

function localRuntime() {
  try {
    const runtime = getRuntimeConfig();
    return runtime.mode === "local" ? runtime : null;
  } catch {
    return null;
  }
}

export function ConvexSource({
  onTableSelect,
  open,
  setOpen,
}: Pick<DataPickerContentProps, "onTableSelect"> & {
  open: boolean;
  setOpen: (value: boolean) => void;
}) {
  const runtime = localRuntime();
  const formId = useId();

  const [imported, setImported] = useState<{ tableId: string; name: string }>();
  const [url, setUrl] = useState("");
  const [path, setPath] = useState("");
  const [args, setArgs] = useState("{}");
  const [review, setReview] = useState<Review>();
  const [excluded, setExcluded] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!runtime) return null;
  if (!open)
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-3 rounded-[var(--inner-radius)] px-3 py-2.5 text-left hover:bg-neutral-bg-subtle focus-visible:ring-2 focus-visible:ring-palette-primary"
      >
        <DatabaseIcon className="size-5" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">Convex</span>
          <span className="block text-xs text-neutral-fg-subtle">
            Subscribe to a public query
          </span>
        </span>
        <ChevronRightIcon className="size-4 text-neutral-fg-subtle" />
      </button>
    );
  const selected = review?.columns
    .filter((c) => !excluded.includes(c.name))
    .map(({ name, type }) => ({ name, type }));
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      const result =
        imported ??
        (await send(runtime, {
          url,
          path,
          args: JSON.parse(args),
          selected,
          signature: review?.signature,
        }));
      if (review) {
        const table = { tableId: result.tableId, name: result.name };
        setImported(table);
        if ((await onTableSelect(table.tableId, table.name)) === null)
          setError("Table imported. Try opening it again.");
        return;
      }
      if (!result.columns.length)
        throw new Error(
          "The query returned no fields. Try again when it has rows.",
        );
      setExcluded([]);
      setReview(result);
    } catch (e) {
      const message =
        e instanceof Error ? e.message : "Could not connect. Try again.";
      setError(
        e instanceof SyntaxError ? "Enter valid JSON arguments." : message,
      );
    } finally {
      setBusy(false);
    }
  };
  const importAction = review ? "Import selected" : "Review fields";
  const action = imported ? "Open table" : importAction;
  return (
    <div className="space-y-4 rounded-lg bg-neutral-bg p-3 text-sm">
      <h3 className="font-medium">
        {review ? "Review Convex fields" : "Connect to Convex"}
      </h3>
      {review ? (
        <ReviewFields
          review={review}
          excluded={excluded}
          setExcluded={setExcluded}
          busy={busy || !!imported}
        />
      ) : (
        <fieldset disabled={busy} className="space-y-3">
          <FormField>
            <FieldLabel htmlFor={`${formId}-url`}>Deployment URL</FieldLabel>
            <Input
              id={`${formId}-url`}
              size="sm"
              placeholder="https://example.convex.cloud"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </FormField>
          <FormField>
            <FieldLabel htmlFor={`${formId}-path`}>Public query</FieldLabel>
            <Input
              id={`${formId}-path`}
              size="sm"
              placeholder="datasets:rows"
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
          </FormField>
          <FormField>
            <FieldLabel htmlFor={`${formId}-args`}>Arguments (JSON)</FieldLabel>
            <Textarea
              id={`${formId}-args`}
              className="min-h-16 border-0 bg-neutral-bg-subtle px-2 py-1.5 font-mono shadow-inner ring-[0.5px] ring-neutral-border ring-offset-0 focus-visible:ring-offset-0"
              value={args}
              onChange={(e) => setArgs(e.target.value)}
            />
          </FormField>
        </fieldset>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="flex justify-between">
        <Button
          label="Back"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            // A committed import can only be reopened, never resubmitted.
            if (imported) return setOpen(false);
            setError("");
            if (review) setReview(undefined);
            else setOpen(false);
          }}
        />
        <Button
          label={busy ? "Connecting…" : action}
          disabled={busy || !url || !path || selected?.length === 0}
          onClick={() => void submit()}
        />
      </div>
    </div>
  );
}

async function send(
  runtime: ReturnType<typeof getRuntimeConfig>,
  body: unknown,
) {
  const response = await fetch(new URL("/api/sources/convex", runtime.url), {
    method: "POST",
    headers: { ...hostHeaders(runtime), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw new Error(
      "Check the URL, allowed hosts, query and arguments. Then review fields again.",
    );
  return response.json();
}
function ReviewFields({
  review,
  excluded,
  setExcluded,
  busy,
}: {
  review: Review;
  excluded: string[];
  setExcluded: (names: string[]) => void;
  busy: boolean;
}) {
  return (
    <div className="space-y-2">
      <p className="text-neutral-fg-subtle">
        {review.previous
          ? "Existing fields stay selected. Check the new fields you want to add."
          : "Only checked fields will be imported. New fields stay excluded."}
      </p>
      <div className="grid grid-cols-[1fr_4rem_1fr] gap-2 text-xs text-neutral-fg-subtle">
        <span>Field</span>
        <span>Type</span>
        <span>Sample</span>
      </div>
      {review.columns.map(
        ({ name, type, sample, selected, isNew, previousType }) => (
          <label
            key={name}
            className="grid cursor-pointer grid-cols-[minmax(0,1fr)_4rem_minmax(0,1fr)] items-center gap-2 py-1 hover:bg-neutral-bg-subtle"
          >
            <span className="flex items-center gap-2 break-all">
              <WorkbenchCheckbox
                disabled={busy || selected}
                checked={!excluded.includes(name)}
                onCheckedChange={(checked) =>
                  setExcluded(
                    checked
                      ? excluded.filter((n) => n !== name)
                      : [...excluded, name],
                  )
                }
              />
              {name}
              {isNew && (
                <Badge color={null} className="px-1.5 py-0 font-medium">
                  New
                </Badge>
              )}
            </span>
            <span className="text-xs text-neutral-fg-subtle">
              {previousType && <>{previousType} → </>}
              {type}
            </span>
            <span className="truncate" title={sample ?? "null"}>
              {sample ?? "null"}
            </span>
          </label>
        ),
      )}
    </div>
  );
}

export function ConvexReview({ sourceId }: { sourceId: string }) {
  const runtime = localRuntime();
  const [review, setReview] = useState<Review>();
  const [excluded, setExcluded] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!runtime) return null;
  async function load() {
    setBusy(true);
    setError(false);
    try {
      const result: Review = await send(getRuntimeConfig(), { sourceId });
      setExcluded(result.columns.filter((c) => !c.selected).map((c) => c.name));
      setReview(result);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  async function apply(current: Review) {
    setBusy(true);
    setError(false);
    try {
      const selected = current.columns
        .filter((c) => !excluded.includes(c.name))
        .map(({ name, type }) => ({ name, type }));
      await send(getRuntimeConfig(), {
        sourceId,
        selected,
        signature: current.signature,
        previous: current.previous,
      });
      setReview(undefined);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        label="Review fields"
        disabled={busy}
        onClick={() => void load()}
      />
      {error && !review && (
        <span role="alert">Could not load fields. Try again.</span>
      )}
      <Dialog
        open={!!review}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setReview(undefined);
            setError(false);
          }
        }}
      >
        <DialogContent className="flex max-h-[90vh] max-w-2xl flex-col overflow-hidden">
          <DialogHeader>
            <DialogTitle>Review Convex fields</DialogTitle>
          </DialogHeader>
          {review && (
            <>
              <div className="min-h-0 overflow-y-auto text-sm">
                <ReviewFields
                  review={review}
                  excluded={excluded}
                  setExcluded={setExcluded}
                  busy={busy}
                />
              </div>
              {error && (
                <p role="alert">
                  Could not update this table. Close and review the latest
                  fields.
                </p>
              )}
              <div className="flex justify-between">
                <Button
                  variant="ghost"
                  label="Cancel"
                  disabled={busy}
                  onClick={() => {
                    setReview(undefined);
                    setError(false);
                  }}
                />
                <Button
                  label="Apply selection"
                  disabled={busy}
                  onClick={() => void apply(review)}
                />
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
