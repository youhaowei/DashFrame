import { useArtifactList } from "@/data/artifact-lists";
import { queryStatus } from "@/data/query-status";
import { api } from "@dashframe/convex-backend/api";
import type { DashboardItem, OutdatedNoteChart, UUID } from "@dashframe/types";
import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@wystack/ui-react";
import {
  AlertCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  EditIcon,
} from "@wystack/ui-react/icons";

/** The dashboard's chart tiles, in reading order, by the name people see. */
function useChartTiles(items: readonly DashboardItem[]) {
  const { data: visualizations } = queryStatus(
    useArtifactList({ query: api.app.listVisualizations, args: {} }),
  );
  return items
    .filter((item) => item.type === "visualization")
    .toSorted((a, b) => a.y - b.y || a.x - b.x)
    .map((item) => ({
      id: item.id,
      name:
        visualizations?.find((chart) => chart.id === item.visualizationId)
          ?.name || "Untitled chart",
    }));
}

/** “A”, “A” and “B”, or “A” and 2 other charts. */
export function chartNamesPhrase(names: readonly string[]): string {
  const [first, second] = names.map((name) => `“${name}”`);
  if (names.length <= 1) return first ?? "A chart";
  if (names.length === 2) return `${first} and ${second}`;
  return `${first} and ${names.length - 1} other charts`;
}

/**
 * Pinned under a note whose charts changed after it was written, so whoever
 * reads the conclusion sees that it may no longer hold.
 */
export function OutdatedNoteNotice({
  items,
  charts,
  onEdit,
  onConfirm,
  confirming,
}: {
  items: readonly DashboardItem[];
  charts: readonly OutdatedNoteChart[];
  onEdit: () => void;
  onConfirm: () => void;
  confirming: boolean;
}) {
  const names = useChartTiles(items)
    .filter((tile) => charts.some((chart) => chart.itemId === tile.id))
    .map((tile) => tile.name);
  return (
    <div
      role="status"
      className="mx-2 mb-2 shrink-0 rounded-md bg-palette-warning/10 px-3 py-2 text-xs text-neutral-fg"
    >
      <p className="flex items-start gap-1.5 leading-5">
        <AlertCircleIcon
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-palette-warning"
        />
        <span className="min-w-0">
          {chartNamesPhrase(names)} changed after this note was written. Check
          that it still holds.
        </span>
      </p>
      <div className="mt-1 flex flex-wrap gap-1 pl-4">
        <Button
          size="sm"
          variant="ghost"
          icon={EditIcon}
          label="Edit note"
          disabled={confirming}
          onClick={onEdit}
        />
        <Button
          size="sm"
          variant="ghost"
          icon={CheckIcon}
          label="Still correct"
          loading={confirming}
          onClick={onConfirm}
        />
      </div>
    </div>
  );
}

function subjectLabel(names: readonly string[] | undefined): string {
  if (!names) return "all charts";
  if (names.length === 0) return "no chart";
  return names.length === 1 ? names[0]! : `${names.length} charts`;
}

/** Chooses the charts a note is about; `undefined` is every chart. */
export function NoteChartsPicker({
  items,
  value,
  onChange,
  disabled,
}: {
  items: readonly DashboardItem[];
  value: UUID[] | undefined;
  onChange: (value: UUID[] | undefined) => void;
  disabled: boolean;
}) {
  const tiles = useChartTiles(items);
  if (tiles.length === 0) return null;
  const chosen = value && tiles.filter((tile) => value.includes(tile.id));
  const label = `About ${subjectLabel(chosen?.map((tile) => tile.name))}`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size="sm"
            variant="ghost"
            label={label}
            disabled={disabled}
            title="When one of these charts changes, this note is marked as possibly out of date."
            className="min-w-0 shrink"
          >
            <span className="truncate">{label}</span>
            <ChevronDownIcon aria-hidden className="ml-1 size-3 shrink-0" />
          </Button>
        }
      />
      <DropdownMenuContent align="start">
        <DropdownMenuCheckboxItem
          checked={!chosen}
          closeOnClick={false}
          onCheckedChange={(all) => onChange(all ? undefined : [])}
        >
          All charts
        </DropdownMenuCheckboxItem>
        {tiles.map((tile) => (
          <DropdownMenuCheckboxItem
            key={tile.id}
            checked={chosen?.includes(tile) ?? false}
            closeOnClick={false}
            onCheckedChange={(on) => {
              const kept = (chosen ?? []).map(({ id }) => id);
              onChange(
                on ? [...kept, tile.id] : kept.filter((id) => id !== tile.id),
              );
            }}
          >
            {tile.name}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
