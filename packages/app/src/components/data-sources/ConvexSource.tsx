import { getRuntimeConfig, hostHeaders } from "@/data/runtime";
import { DatabaseIcon, ChevronRightIcon } from "@wystack/ui-react/icons";
import { Button } from "@wystack/ui-react";
import { useState } from "react";
import type { DataPickerContentProps } from "./DataPickerContent";

type Field = { name: string; type: string; sample: string | null };
type Review = { columns: Field[]; signature: string };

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
      const response = await fetch(
        new URL("/api/sources/convex", runtime.url),
        {
          method: "POST",
          headers: {
            ...hostHeaders(runtime),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            url,
            path,
            args: JSON.parse(args),
            selected,
            signature: review?.signature,
          }),
        },
      );
      if (!response.ok)
        throw new Error(
          "Check the URL, allowed hosts, query and arguments. Then review fields again.",
        );
      const result = await response.json();
      if (review) {
        await onTableSelect(result.tableId, result.name);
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
  const action = review ? "Import selected" : "Review fields";
  const input =
    "mt-1 block w-full rounded-md bg-neutral-bg-subtle px-3 py-2 text-sm";
  return (
    <div className="space-y-4 rounded-lg bg-neutral-bg p-3 text-sm">
      <h3 className="font-medium">
        {review ? "Review Convex fields" : "Connect to Convex"}
      </h3>
      {review ? (
        <div className="space-y-2">
          <p className="text-neutral-fg-subtle">
            Only checked fields will be imported. New fields stay excluded.
          </p>
          <div className="grid grid-cols-[1fr_4rem_1fr] gap-2 text-xs text-neutral-fg-subtle">
            <span>Field</span>
            <span>Type</span>
            <span>Sample</span>
          </div>
          {review.columns.map(({ name, type, sample }) => (
            <label
              key={name}
              className="grid cursor-pointer grid-cols-[minmax(0,1fr)_4rem_minmax(0,1fr)] items-center gap-2 py-1 hover:bg-neutral-bg-subtle"
            >
              <span className="flex items-center gap-2 break-all">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={!excluded.includes(name)}
                  onChange={(e) =>
                    setExcluded(
                      e.target.checked
                        ? excluded.filter((n) => n !== name)
                        : [...excluded, name],
                    )
                  }
                />
                {name}
              </span>
              <span className="text-xs text-neutral-fg-subtle">{type}</span>
              <span className="truncate" title={sample ?? "null"}>
                {sample ?? "null"}
              </span>
            </label>
          ))}
        </div>
      ) : (
        <fieldset disabled={busy} className="space-y-3">
          <label className="block">
            Deployment URL
            <input
              className={input}
              placeholder="https://example.convex.cloud"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          <label className="block">
            Public query
            <input
              className={input}
              placeholder="datasets:rows"
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
          </label>
          <label className="block">
            Arguments (JSON)
            <textarea
              className={input + " font-mono"}
              value={args}
              onChange={(e) => setArgs(e.target.value)}
            />
          </label>
        </fieldset>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="flex justify-between">
        <Button
          label="Back"
          variant="ghost"
          disabled={busy}
          onClick={() => {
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
