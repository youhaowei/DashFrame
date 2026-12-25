import {
  projectReportLayouts,
  REPORT_GRID_COLS,
} from "@/components/dashboards/DashboardGrid";
import { MarkdownWidget } from "@/components/dashboards/MarkdownWidget";
import { readableFilters } from "@/components/preview-diff/readable-values";
import { computeItemOverrides } from "@/lib/dashboards/controls";
import type {
  DashboardItemOverrides,
  Insight,
  PreviewDiff,
  PreviewDirectNode,
} from "@dashframe/types";
import { cn } from "@wystack/ui-react";
import GridLayout, { WidthProvider } from "react-grid-layout";
import { ChartSide } from "./ChartSide";
import {
  proposedControls,
  proposedLayout,
  type LaidOutTile,
} from "./dashboard-layout";
import {
  artifactNames,
  draftChangesSource,
  type DraftArtifacts,
} from "./draft-artifacts";

const Grid = WidthProvider(GridLayout);

/** The dashboard's 12-column grid at about three quarters of its size. */
const ROW_HEIGHT = 44; // px
const GAP = 12; // px
/** A tile's padding and its chart's name. */
const TILE_CHROME = 40; // px
/** Shorter than this, a chart is axes without a drawing. */
const MIN_CHART_HEIGHT = 60; // px
/** Each chart is a query, so a long dashboard draws the first ones only. */
const MAX_DRAWN_CHARTS = 8;

/**
 * The dashboard as the draft leaves it: every tile in its place, charts and
 * notes drawn, with a mark on what the draft adds, moves or changes.
 */
export function DashboardLayoutPreview({
  node,
  diff,
  artifacts,
}: {
  node: PreviewDirectNode;
  diff: PreviewDiff;
  artifacts: DraftArtifacts;
}) {
  const tiles = proposedLayout(node);
  if (!tiles) return null;
  const controls = proposedControls(node);
  const drawn = new Set(
    tiles
      .filter(({ item }) => item.type === "visualization")
      .toSorted((a, b) => a.item.y - b.item.y || a.item.x - b.item.x)
      .slice(0, MAX_DRAWN_CHARTS)
      .map(({ item }) => item.id),
  );
  return (
    <section aria-label="Dashboard layout" className="space-y-1.5">
      <h4 className="text-xs font-medium text-neutral-fg">
        How the dashboard will look
      </h4>
      <div className="overflow-x-auto rounded-md bg-gallery-canvas p-3">
        <div className="min-w-[560px]">
          {/* The dashboard's own grid, so tiles close gaps and make room for
              each other here exactly as they will there. */}
          <Grid
            layout={projectReportLayouts(tiles.map(({ item }) => item)).lg}
            cols={REPORT_GRID_COLS.lg}
            rowHeight={ROW_HEIGHT}
            margin={[GAP, GAP]}
            containerPadding={[0, 0]}
            isDraggable={false}
            isResizable={false}
          >
            {tiles.map(({ item, mark }) => (
              <div
                key={item.id}
                className={cn(
                  "flex min-w-0 flex-col overflow-hidden rounded-md bg-gallery-paper p-2 shadow-[var(--shadow-xs)]",
                  mark && "outline-1 -outline-offset-1 outline-palette-primary",
                )}
              >
                <Tile
                  item={item}
                  mark={mark}
                  draw={drawn.has(item.id)}
                  overrides={computeItemOverrides(item, controls)}
                  diff={diff}
                  artifacts={artifacts}
                />
              </div>
            ))}
          </Grid>
        </div>
      </div>
    </section>
  );
}

function Tile({
  item,
  mark,
  draw,
  overrides,
  diff,
  artifacts,
}: LaidOutTile & {
  draw: boolean;
  overrides: DashboardItemOverrides | undefined;
  diff: PreviewDiff;
  artifacts: DraftArtifacts;
}) {
  const markLabel = mark && (
    <span className="shrink-0 text-[11px] font-medium text-palette-primary">
      {mark}
    </span>
  );
  if (item.type === "markdown")
    return (
      <>
        {markLabel}
        <MarkdownWidget
          content={item.content ?? ""}
          isEditing={false}
          onSave={() => {}}
          onCancel={() => {}}
          className="min-h-0 flex-1 px-0 py-0"
        />
      </>
    );

  const { after } = artifacts;
  const chart = item.visualizationId
    ? after.visualizations.get(item.visualizationId)
    : undefined;
  const insight = chart && after.insights.get(chart.insightId);
  const height =
    item.height * ROW_HEIGHT + (item.height - 1) * GAP - TILE_CHROME;
  let instead: string | null = null;
  if (!chart || !insight) instead = "This chart is no longer available.";
  else if (item.view === "table") instead = "Shown as a table.";
  // The chart's own result is not what this tile shows.
  else if (overrides && changesResult(overrides, insight))
    instead = overrideNote(overrides, artifacts);
  else if (draftChangesSource(insight, after, diff))
    instead = "Its table changes too, so it can't be drawn until you publish.";
  else if (!draw || height < MIN_CHART_HEIGHT) instead = "";
  return (
    <>
      <p className="flex min-w-0 shrink-0 items-baseline gap-2 pb-1 text-[11px]">
        <span className="min-w-0 truncate font-medium text-neutral-fg">
          {chart?.name ?? "Chart"}
        </span>
        {markLabel}
      </p>
      {instead === null && chart && insight ? (
        <ChartSide
          chart={chart}
          insight={insight}
          set={after}
          height={height}
        />
      ) : (
        <p className="text-[11px] text-neutral-fg-subtle">{instead}</p>
      )}
    </>
  );
}

/**
 * Whether a tile's settings make it differ from its chart. A dashboard filter
 * nobody has set only lifts the insight's own filter on that field, so without
 * one there it changes nothing.
 */
function changesResult(
  { filters = [], sorts, limit }: DashboardItemOverrides,
  insight: Insight,
): boolean {
  return (
    limit !== undefined ||
    Boolean(sorts?.length) ||
    filters.some(
      ({ cleared, field }) =>
        !cleared || insight.filters?.some((filter) => filter.field === field),
    )
  );
}

/** What a tile shows that its chart alone does not. */
function overrideNote(
  overrides: DashboardItemOverrides,
  artifacts: DraftArtifacts,
): string {
  const filters = readableFilters(
    overrides.filters?.filter(({ cleared }) => !cleared),
    artifactNames(artifacts),
  );
  return filters
    ? `Filtered on this dashboard: ${filters}`
    : "Has its own settings on this dashboard.";
}
