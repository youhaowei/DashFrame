import { useArtifactList } from "@/data/artifact-lists";
import { queryStatus } from "@/data/query-status";
import { api } from "@dashframe/convex-backend/api";
import { Button, cn } from "@wystack/ui-react";
import { AlertCircleIcon } from "@wystack/ui-react/icons";
import { useId, useMemo, useState } from "react";
import {
  describeSide,
  kindNoun,
  placeLabel,
  stepSummaries,
  type ConflictNames,
  type ConflictPlace,
  type DraftConflict,
} from "./conflict-copy";
import { describePath, type DraftReview } from "./draft-review";

type Keep = "live" | "draft";
export type ConflictChoice = { key: string; keep: Keep };

export interface DraftConflictsProps {
  review: DraftReview;
  visualizationName: (id: string) => string | undefined;
  busy: boolean;
  onResolve: (choices: ConflictChoice[]) => void;
}

/**
 * What the draft and the project both changed since the draft was made, with
 * both versions side by side. Applying the choices updates the draft, so the
 * list below shows what publishing will do; nothing is published here.
 */
export function DraftConflicts({
  review,
  visualizationName,
  busy,
  onResolve,
}: DraftConflictsProps) {
  const { conflicts } = review;
  // Keyed by the state each conflict was read in: if the project changes
  // again, the new conflict starts unanswered.
  const [picked, setPicked] = useState<Record<string, Keep>>({});
  const { data: tables } = queryStatus(
    useArtifactList({ query: api.app.listDataTables, args: {} }),
  );
  const names = useMemo<ConflictNames>(() => {
    const columns = new Map(
      (tables ?? []).flatMap((table) =>
        [...table.fields, ...table.metrics].map(
          (column) => [column.id as string, column.name] as const,
        ),
      ),
    );
    return {
      visualization: visualizationName,
      column: (id) => columns.get(id),
    };
  }, [tables, visualizationName]);

  const choices = conflicts.flatMap(({ key }): ConflictChoice[] => {
    const keep = picked[key];
    return keep ? [{ key, keep }] : [];
  });
  const many = conflicts.length > 1;

  return (
    <section
      aria-label="Conflicts"
      className="flex flex-col gap-4 rounded-[var(--inner-radius)] bg-palette-warning/10 p-3"
    >
      <div className="flex items-start gap-2">
        <AlertCircleIcon
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-palette-warning"
        />
        <div>
          <h2 className="text-[13px] font-semibold text-neutral-fg">
            {many
              ? `${conflicts.length} conflicts to resolve`
              : "1 conflict to resolve"}
          </h2>
          <p className="text-xs text-neutral-fg-subtle">
            The project changed after this draft was made. Choose which version
            to keep, then publish.
          </p>
        </div>
      </div>

      {conflicts.map((conflict) => (
        <Conflict
          key={conflict.key}
          conflict={conflict}
          names={names}
          steps={stepSummaries(review, conflict.commandIndexes, describePath)}
          keep={picked[conflict.key] ?? null}
          disabled={busy}
          onKeep={(keep) =>
            setPicked((current) => ({ ...current, [conflict.key]: keep }))
          }
        />
      ))}

      <div className="flex justify-end">
        <Button
          size="sm"
          label={many ? "Apply choices" : "Apply choice"}
          disabled={busy || choices.length < conflicts.length}
          onClick={() => onResolve(choices)}
        />
      </div>
    </section>
  );
}

function Conflict({
  conflict,
  names,
  steps,
  keep,
  disabled,
  onKeep,
}: {
  conflict: DraftConflict;
  names: ConflictNames;
  steps: string[];
  keep: Keep | null;
  disabled: boolean;
  onKeep: (keep: Keep) => void;
}) {
  const group = useId();
  const { places, reason, canKeepDraft } = conflict;
  const whole = reason !== "edited";
  const artifact = places[0]!;
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="mb-1.5 text-xs text-neutral-fg">
        <span className="font-medium">{conflictTitle(conflict, names)}</span>
        {!whole && (
          <span className="text-neutral-fg-subtle">
            {" "}
            · {artifactLabel(places)}
          </span>
        )}
      </legend>
      <div className={cn("grid gap-2", canKeepDraft && "sm:grid-cols-2")}>
        <Choice
          group={group}
          title={liveTitle(reason)}
          checked={keep === "live"}
          onSelect={() => onKeep("live")}
          note={`Drops from the draft: ${steps.join(", ")}`}
        >
          {!whole && <Sides places={places} side="live" names={names} />}
        </Choice>
        {canKeepDraft && (
          <Choice
            group={group}
            title={
              reason === "draftDeletes"
                ? `Delete the ${kindNoun(artifact.kind)}`
                : "Use the draft's"
            }
            checked={keep === "draft"}
            onSelect={() => onKeep("draft")}
          >
            {!whole && <Sides places={places} side="draft" names={names} />}
          </Choice>
        )}
      </div>
    </fieldset>
  );
}

function liveTitle(reason: DraftConflict["reason"]): string {
  if (reason === "liveDeleted") return "Leave it deleted";
  if (reason === "exists") return "Keep the existing one";
  return "Keep current";
}

function artifactLabel(places: ConflictPlace[]): string {
  const labels = new Set(
    places.map(({ kind, name }) => `${kindNoun(kind)} “${name}”`),
  );
  return [...labels].join(", ");
}

function conflictTitle(
  { places, reason }: DraftConflict,
  names: ConflictNames,
): string {
  const { kind, name } = places[0]!;
  const artifact = `${kindNoun(kind)} “${name}”`;
  if (reason === "liveDeleted")
    return `The ${artifact} was deleted, and the draft changes it`;
  if (reason === "draftDeletes")
    return `The draft deletes the ${artifact}, which has changed since`;
  if (reason === "exists")
    return `The draft creates the ${artifact}, which already exists`;
  return [...new Set(places.map((place) => placeLabel(place, names)))].join(
    ", ",
  );
}

/** What one version says at each conflicting place. */
function Sides({
  places,
  side,
  names,
}: {
  places: ConflictPlace[];
  side: Keep;
  names: ConflictNames;
}) {
  return places.map((place) => {
    const live = describeSide(place, place.live, names),
      draft = describeSide(place, place.draft, names);
    const [value, fallback] =
      side === "live"
        ? [live, "Changed after the draft was made"]
        : [draft, "Changed by the draft"];
    return (
      <span
        key={`${place.nodeId}:${place.property}:${String(place.item?.id)}`}
        className="block"
      >
        {places.length > 1 && (
          <span className="block text-[11px] text-neutral-fg-subtle">
            {placeLabel(place, names)}
          </span>
        )}
        <span className="line-clamp-6 [overflow-wrap:anywhere] whitespace-pre-line">
          {/* Two versions that read the same would look like no conflict. */}
          {live === draft ? fallback : (value ?? fallback)}
        </span>
      </span>
    );
  });
}

function Choice({
  group,
  title,
  checked,
  onSelect,
  note,
  children,
}: {
  group: string;
  title: string;
  checked: boolean;
  onSelect: () => void;
  note?: string;
  children?: React.ReactNode;
}) {
  return (
    <label
      className={cn(
        "flex min-w-0 cursor-pointer items-start gap-2 rounded-[var(--inner-radius)] bg-neutral-bg px-3 py-2 text-xs text-neutral-fg ring-1 transition-shadow duration-150 ring-inset motion-reduce:transition-none",
        "has-focus-visible:ring-2 has-focus-visible:ring-neutral-ring has-disabled:cursor-default",
        checked
          ? "ring-palette-primary"
          : "ring-neutral-border hover:ring-neutral-fg-subtle",
      )}
    >
      <input
        type="radio"
        name={group}
        checked={checked}
        onChange={onSelect}
        className="mt-0.5 size-3.5 shrink-0 accent-palette-primary outline-none dark:[color-scheme:dark]"
      />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="font-medium">{title}</span>
        {children}
        {note && (
          <span className="[overflow-wrap:anywhere] text-[11px] text-neutral-fg-subtle">
            {note}
          </span>
        )}
      </span>
    </label>
  );
}
