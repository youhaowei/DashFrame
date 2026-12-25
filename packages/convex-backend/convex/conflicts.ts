import type { QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import type { ArtifactKind } from "@dashframe/types";
import { batchStep } from "./engine";
import { conflictBaseline, historicalGraph } from "./ga4Contracts";
import { graphKey, type Change, type Graph } from "./graph";
import { artifactKinds, type ArtifactRow, type ArtifactTable } from "./model";
import { redact } from "./preview";
import { find, openGraph, rowValue, type Principal } from "./store";
import { stable, type Command, type Json, type ObjectValue } from "./values";

/** One thing both the draft and the live project changed. */
export interface ConflictPlace {
  kind: ArtifactKind;
  nodeId: string;
  /** The artifact's live name, or its last known one once deleted. */
  name: string;
  /**
   * What was changed: an artifact property ("name", "filters"), "tile" or
   * "tilePlace" for one dashboard tile, "field" or "metric" for one table
   * column definition, or "artifact" when one side deleted or created it.
   */
  property: string;
  /** The tile, field, or metric the property belongs to. */
  item?: ObjectValue;
  /** The value now, and the value the draft gives it; absent once removed. */
  live?: Json;
  draft?: Json;
}

export interface DraftConflict {
  /** Names this conflict in the state it was read in; see `resolvedCommands`. */
  key: string;
  /**
   * - `edited`: both sides changed the same property.
   * - `liveDeleted`: the draft edits an artifact that no longer exists.
   * - `draftDeletes`: the draft deletes an artifact that changed since.
   * - `exists`: the draft creates an artifact whose id is now taken.
   */
  reason: "edited" | "liveDeleted" | "draftDeletes" | "exists";
  places: ConflictPlace[];
  /** The draft steps behind it: keeping the live version drops these. */
  commandIndexes: number[];
  /** Whether the draft's steps still run against the live version. */
  canKeepDraft: boolean;
}

export interface ConflictChoice {
  key: string;
  keep: "live" | "draft";
}

type Part = { property: string; item?: ObjectValue; value: Json };
type Parts = Map<string, Part>;
type Moved = {
  change: Doc<"draftChanges">;
  table: ArtifactTable;
  live: ArtifactRow | null;
  liveParts: Parts;
  baseParts: Parts;
  /** Parts the live project changed since the draft was made. */
  changed: string[];
};
type Found = {
  reason: DraftConflict["reason"];
  row: string;
  /** The part that conflicts, or null for the whole artifact. */
  part: string | null;
  place: ConflictPlace;
  /** The live artifact, when `place` stands for all of it without showing it. */
  live?: Json[];
};

// Bookkeeping that every write replaces, never a choice someone made.
const BOOKKEEPING = new Set([
  "workspaceId",
  "id",
  "revision",
  "createdAt",
  "updatedAt",
  "refreshRevision",
]);
const TILE_PLACE = ["x", "y", "width", "height"];
const TABLE_LISTS = { fields: "field", metrics: "metric" } as const;

const isEmpty = (value: unknown) =>
  value === undefined ||
  value === null ||
  (Array.isArray(value) && value.length === 0);
const sameValue = (a: unknown, b: unknown) =>
  (isEmpty(a) && isEmpty(b)) || stable(a) === stable(b);

function pick(value: ObjectValue, keep: (key: string) => boolean): ObjectValue {
  return Object.fromEntries(Object.entries(value).filter(([key]) => keep(key)));
}

/**
 * An artifact as the parts two people can change independently. Each command
 * rewrites only some of them, so edits to different parts merge when the
 * draft's commands run on the live version. The first segment of a part's key
 * is the row key it comes from.
 */
function rowParts(table: ArtifactTable, row: ArtifactRow | null): Parts {
  const parts: Parts = new Map();
  for (const [key, value] of Object.entries(row ?? {})) {
    if (BOOKKEEPING.has(key) || isEmpty(value)) continue;
    if (table === "insights" && key === "definition")
      for (const [property, entry] of Object.entries(value as ObjectValue)) {
        if (!isEmpty(entry))
          parts.set(`${key}.${property}`, { property, value: entry });
      }
    else if (table === "dashboards" && key === "layout")
      for (const tile of value as ObjectValue[]) {
        const item = pick(tile, (k) => !TILE_PLACE.includes(k));
        parts.set(`${key}.${String(tile.id)}`, {
          property: "tile",
          item,
          value: item,
        });
        parts.set(`${key}.${String(tile.id)}.place`, {
          property: "tilePlace",
          item,
          value: pick(tile, (k) => TILE_PLACE.includes(k)),
        });
      }
    else if (table === "dataTables" && key in TABLE_LISTS)
      for (const item of value as ObjectValue[])
        parts.set(`${key}.${String(item.id)}`, {
          property: TABLE_LISTS[key as keyof typeof TABLE_LISTS],
          item,
          value: item,
        });
    else parts.set(key, { property: key, value: value as Json });
  }
  return parts;
}

function changedParts(before: Parts, after: Parts): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (key) => !sameValue(before.get(key)?.value, after.get(key)?.value),
  );
}

/** Which draft command changed which part, as "row|part" (or "row|"). */
type Touches = Map<string, Set<number>>;

/**
 * Run the draft one command at a time, noting what each one changes. Skips the
 * commands that no longer run and returns their indexes.
 */
async function trace(
  graph: Graph,
  commands: Command[],
  workspaceId: string,
  now: number,
  rows: ReadonlySet<string>,
  touches: Touches,
): Promise<Set<number>> {
  const note = (key: string, index: number) => {
    const indexes = touches.get(key) ?? new Set<number>();
    touches.set(key, indexes.add(index));
  };
  const noteChange = (change: Change, index: number) => {
    const row = graphKey(change.table, change.id);
    if (!rows.has(row)) return;
    note(`${row}|`, index);
    for (const part of changedParts(
      rowParts(change.table, change.base),
      rowParts(change.table, change.value),
    ))
      note(`${row}|${part}`, index);
  };
  const failed = new Set<number>(),
    step = batchStep(graph, commands, workspaceId, now, { host: true });
  for (const index of commands.keys()) {
    const mark = graph.mark();
    try {
      await step(index);
    } catch {
      graph.restore(mark);
      failed.add(index);
      continue;
    }
    for (const change of graph.changesSince(mark)) noteChange(change, index);
  }
  return failed;
}

/** Whether a command names an artifact, even if running it changes nothing. */
export function mentions(command: Command, id: string): boolean {
  return stable(command.args).includes(id);
}

function shown(property: string, value: Json | undefined): Json | undefined {
  // A source's settings can hold credentials; say they changed, not to what.
  if (value === undefined || property === "config") return undefined;
  return redact(value);
}

function partPlace(
  { table, change, live, liveParts, baseParts }: Moved,
  key: string,
  draftParts: Parts,
): ConflictPlace {
  const mine = draftParts.get(key),
    theirs = liveParts.get(key),
    known = theirs ?? mine ?? baseParts.get(key),
    property = known?.property ?? key,
    current = shown(property, theirs?.value),
    proposed = shown(property, mine?.value);
  return {
    kind: artifactKinds[table],
    nodeId: change.id,
    name: live?.name ?? change.base?.name ?? "",
    property,
    ...(known?.item ? { item: redact(known.item) as ObjectValue } : {}),
    ...(current === undefined ? {} : { live: current }),
    ...(proposed === undefined ? {} : { draft: proposed }),
  };
}

function wholePlace(
  change: Doc<"draftChanges">,
  live: ArtifactRow | null,
): ConflictPlace {
  return {
    kind: artifactKinds[change.table as ArtifactTable],
    nodeId: change.id,
    name: live?.name ?? change.base?.name ?? change.value?.name ?? "",
    property: "artifact",
  };
}

/** Parts the draft itself set, compared with the version it was made from. */
function draftEdits({ change, table, baseParts, changed }: Moved): string[] {
  // GA4 repairs can make two different edits read the same afterwards, so
  // those rows record which keys the draft's commands really wrote.
  if (change.editedKeys) {
    const keys = new Set(change.editedKeys);
    return changed.filter((part) => keys.has(part.split(".")[0]!));
  }
  return changedParts(baseParts, rowParts(table, change.value));
}

/**
 * Everything the draft and the live project both changed since the draft was
 * made. Publishing runs the draft's commands on the live version, so a part
 * conflicts when both sides set it to different values, or when the draft's
 * commands would overwrite a live change they never saw. Changes to different
 * parts merge and are not listed.
 */
export async function draftConflicts(
  ctx: QueryCtx,
  who: Principal,
  changes: Doc<"draftChanges">[],
  commands: Command[],
  now: number,
): Promise<DraftConflict[]> {
  const found: Found[] = [];
  const moved: Moved[] = [];
  // Gone live, and the draft deletes it too or sets what it already held: only
  // a conflict if a draft step then fails.
  const deletedTwice = new Map<string, Doc<"draftChanges">>();
  const baseline = conflictBaseline(historicalGraph(ctx, who, changes));
  for (const change of changes) {
    const table = change.table as ArtifactTable,
      row = graphKey(table, change.id);
    // Cached results go with the artifact that owns them.
    if (table === "dataFrames" && !change.value) continue;
    const doc = await find(ctx, who.workspaceId, table, change.id),
      live = doc && rowValue(doc);
    if (!change.base) {
      if (live)
        found.push({
          reason: "exists",
          row,
          part: null,
          place: wholePlace(change, live),
        });
      continue;
    }
    if (!doc || !live) {
      if (!change.value || sameValue(change.base, change.value))
        deletedTwice.set(row, change);
      else
        found.push({
          reason: "liveDeleted",
          row,
          part: null,
          place: wholePlace(change, null),
        });
      continue;
    }
    const baseParts = rowParts(table, await baseline(change, doc)),
      liveParts = rowParts(table, live),
      changed = changedParts(baseParts, liveParts);
    if (!changed.length) continue;
    if (!change.value) {
      found.push({
        reason: "draftDeletes",
        row,
        part: null,
        place: wholePlace(change, live),
        live: [...liveParts].map(([part, { value }]) => [part, value]),
      });
      continue;
    }
    moved.push({ change, table, live, liveParts, baseParts, changed });
  }
  if (!found.length && !moved.length && !deletedTwice.size) return [];

  const rows = new Set([
    ...found.map((entry) => entry.row),
    ...moved.map(({ table, change }) => graphKey(table, change.id)),
    ...deletedTwice.keys(),
  ]);
  const touches: Touches = new Map();
  // On the version the draft was made from, then on the live one: a command
  // can restate a value the draft never changed and still overwrite a live
  // edit to it.
  await trace(
    historicalGraph(ctx, who, changes),
    commands,
    who.workspaceId,
    now,
    rows,
    touches,
  );
  const outcome = openGraph(ctx, who),
    failed = await trace(
      outcome,
      commands,
      who.workspaceId,
      now,
      rows,
      touches,
    );

  for (const entry of moved) {
    const { change, table, liveParts, changed } = entry,
      row = graphKey(table, change.id),
      draftParts = rowParts(table, change.value),
      edited = new Set(draftEdits(entry)),
      after = rowParts(table, (await outcome.find(table, change.id)) ?? null);
    for (const part of changed) {
      const live = liveParts.get(part)?.value;
      const overwrites = !sameValue(after.get(part)?.value, live);
      const disagrees =
        edited.has(part) &&
        (change.editedKeys !== undefined ||
          !sameValue(draftParts.get(part)?.value, live));
      if (overwrites || disagrees)
        found.push({
          reason: "edited",
          row,
          part,
          place: partPlace(entry, part, draftParts),
        });
    }
  }
  for (const [row, change] of deletedTwice) {
    // A step that set what the row already held changed nothing to trace.
    if (change.value)
      for (const index of failed)
        if (mentions(commands[index]!, change.id))
          touches.set(
            `${row}|`,
            (touches.get(`${row}|`) ?? new Set<number>()).add(index),
          );
    if ([...(touches.get(`${row}|`) ?? [])].some((step) => failed.has(step)))
      found.push({
        reason: "liveDeleted",
        row,
        part: null,
        place: wholePlace(change, null),
      });
  }
  noteNoOpFailures(found, moved, commands, touches, failed);
  return group(found, touches, failed);
}

/**
 * A step that set what a row already held changed nothing to trace. When the
 * live version then loses what it set, such as a field, the step fails: name
 * the parts it was about, so the person can drop it.
 */
function noteNoOpFailures(
  found: Found[],
  moved: Moved[],
  commands: Command[],
  touches: Touches,
  failed: ReadonlySet<number>,
): void {
  const covered = new Set(
    found.flatMap((entry) => [...stepsBehind(entry, touches)]),
  );
  for (const index of failed) {
    if (covered.has(index)) continue;
    const command = commands[index]!;
    for (const entry of moved) {
      if (!mentions(command, entry.change.id)) continue;
      const row = graphKey(entry.table, entry.change.id),
        draftParts = rowParts(entry.table, entry.change.value),
        places = entry.changed.map((part) => ({
          part,
          place: partPlace(entry, part, draftParts),
        })),
        named = places.filter(
          ({ place }) => place.item && mentions(command, String(place.item.id)),
        );
      for (const { part, place } of named.length ? named : places) {
        const key = `${row}|${part}`;
        touches.set(key, (touches.get(key) ?? new Set<number>()).add(index));
        found.push({ reason: "edited", row, part, place });
      }
    }
  }
}

/**
 * The draft steps behind one conflict. A GA4 row conflicts on a whole key, so
 * the part the live version changed may be one no step wrote; the steps that
 * wrote the rest of that key, or failing that the row, are behind it then.
 */
function stepsBehind({ row, part }: Found, touches: Touches): Set<number> {
  const exact = touches.get(`${row}|${part ?? ""}`);
  if (exact || part === null) return new Set(exact);
  const key = `${row}|${part.split(".")[0]!}`,
    related = [...touches].filter(
      ([touched]) => touched === key || touched.startsWith(`${key}.`),
    );
  return related.length
    ? new Set(related.flatMap(([, steps]) => [...steps]))
    : new Set(touches.get(`${row}|`));
}

/**
 * Conflicts that share a draft step are one choice: a step is kept or dropped
 * whole, so its conflicts cannot be answered separately.
 */
function group(
  found: Found[],
  touches: Touches,
  failed: ReadonlySet<number>,
): DraftConflict[] {
  const groups: { entries: Found[]; steps: Set<number> }[] = [];
  for (const entry of found) {
    const steps = stepsBehind(entry, touches);
    const joined = groups.filter((g) => [...steps].some((s) => g.steps.has(s)));
    const merged = {
      entries: [...joined.flatMap((g) => g.entries), entry],
      steps: new Set([...joined.flatMap((g) => [...g.steps]), ...steps]),
    };
    for (const g of joined) groups.splice(groups.indexOf(g), 1);
    groups.push(merged);
  }
  return groups.map(({ entries, steps }) => {
    const places = entries.map((entry) => entry.place),
      commandIndexes = [...steps].sort((a, b) => a - b),
      reason = (entries.find((e) => e.part === null) ?? entries[0]!).reason;
    return {
      key: fingerprint({
        rows: entries.map(({ row, part }) => [row, part]),
        places,
        live: entries.map((entry) => entry.live ?? null),
        commandIndexes,
      }),
      reason,
      places,
      commandIndexes,
      canKeepDraft:
        entries.every((e) => e.part !== null || e.reason === "draftDeletes") &&
        ![...steps].some((step) => failed.has(step)),
    };
  });
}

function fingerprint(value: unknown): string {
  let hash = 2166136261;
  for (const c of stable(value)) {
    hash ^= c.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

/**
 * The draft's commands once every conflict is answered, or null when the
 * answers do not match the conflicts as they stand now: the live version moved
 * again, so the person has not seen what they would be choosing.
 */
export function resolvedCommands(
  commands: Command[],
  conflicts: DraftConflict[],
  choices: ConflictChoice[],
): Command[] | null {
  const chosen = new Map(choices.map((choice) => [choice.key, choice.keep]));
  if (chosen.size !== conflicts.length || choices.length !== conflicts.length)
    return null;
  const dropped = new Set<number>();
  for (const conflict of conflicts) {
    const keep = chosen.get(conflict.key);
    if (!keep || (keep === "draft" && !conflict.canKeepDraft)) return null;
    if (keep === "draft") continue;
    if (!conflict.commandIndexes.length) return null;
    for (const index of conflict.commandIndexes) dropped.add(index);
  }
  return commands.filter((_, index) => !dropped.has(index));
}
