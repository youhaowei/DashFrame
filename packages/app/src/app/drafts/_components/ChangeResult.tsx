import { MarkdownWidget } from "@/components/dashboards/MarkdownWidget";
import { UnsavedVisualizationPreview } from "@/components/visualizations/VisualizationPreview";
import { useSeenOnce } from "@/hooks/useSeenOnce";
import type {
  Insight,
  PreviewDiff,
  PreviewDirectNode,
  Visualization,
} from "@dashframe/types";
import { Button, cn } from "@wystack/ui-react";
import type { ReactNode } from "react";
import {
  draftChangesSource,
  type ArtifactSet,
  type DraftArtifacts,
} from "./draft-artifacts";
import type { DraftChange } from "./draft-review";
import { InsightNumbers } from "./InsightNumbers";
import { noteChanges, type NoteChange } from "./note-changes";

type NodeChange = Extract<DraftChange, { type: "node" }>;

const CHART_HEIGHT = 220; // px
/** Charts an insight change redraws, before the rest are only counted. */
const MAX_REDRAWN_CHARTS = 4;

/** Whether a card has a result to show, before any data is loaded. */
export function hasResult({ node }: NodeChange): boolean {
  if (node.change === "noop") return false;
  return (
    node.kind === "visualization" ||
    node.kind === "insight" ||
    (node.kind === "dashboard" && noteChanges(node).length > 0)
  );
}

/**
 * What one change looks like once published: the chart, the numbers, or the
 * notes' full text, beside what is saved now when there is something to
 * compare it with.
 */
export function ChangeResult({
  change,
  diff,
  artifacts,
}: {
  change: NodeChange;
  diff: PreviewDiff;
  artifacts: DraftArtifacts;
}) {
  // Every chart is a query, so a long draft loads the ones near the view.
  const { ref, seen } = useSeenOnce("400px");
  const { node } = change;
  return (
    <div ref={ref} className="flex flex-col gap-3 px-3 pb-3">
      {node.kind === "dashboard" ? (
        <Notes node={node} />
      ) : (
        seen && (
          <ComputedResult change={change} diff={diff} artifacts={artifacts} />
        )
      )}
    </div>
  );
}

function ComputedResult({
  change: { node, downstream },
  diff,
  artifacts,
}: Parameters<typeof ChangeResult>[0]) {
  // With a list missing, a chart the draft keeps would look deleted.
  if (artifacts.isError)
    return (
      <p
        role="alert"
        className="flex items-center gap-2 text-xs text-neutral-fg-subtle"
      >
        Couldn&apos;t load this result.
        <Button
          variant="ghost"
          size="sm"
          label="Try again"
          onClick={() => globalThis.location.reload()}
        />
      </p>
    );
  if (artifacts.isLoading) return null;
  const deleted = node.proposedDefinition.deleted === true;
  if (node.kind === "visualization")
    return (
      <ChartComparison
        chartId={node.nodeId}
        deleted={deleted}
        diff={diff}
        artifacts={artifacts}
      />
    );

  const before = artifacts.before.insights.get(node.nodeId);
  const after = deleted ? undefined : artifacts.after.insights.get(node.nodeId);
  // A chart the draft changes itself has its own card.
  const charts = deleted
    ? []
    : downstream.filter(({ kind }) => kind === "visualization");
  const more = charts.length - MAX_REDRAWN_CHARTS;
  return (
    <>
      {after && draftChangesSource(after, artifacts.after, diff) ? (
        <SourceChangesToo />
      ) : (
        <InsightNumbers before={before} after={after} />
      )}
      {charts.slice(0, MAX_REDRAWN_CHARTS).map(({ nodeId, name }) => (
        <section key={nodeId} aria-label={name} className="space-y-1.5">
          <h4 className="text-xs font-medium text-neutral-fg">{name}</h4>
          <ChartComparison
            chartId={nodeId}
            deleted={false}
            diff={diff}
            artifacts={artifacts}
          />
        </section>
      ))}
      {more > 0 && (
        <p className="text-xs text-neutral-fg-subtle">
          {`${more} more chart${more === 1 ? "" : "s"} will update too.`}
        </p>
      )}
    </>
  );
}

function SourceChangesToo() {
  return (
    <p className="text-xs text-neutral-fg-subtle">
      This draft also changes the table behind this result, so the new result
      can&apos;t be shown until you publish.
    </p>
  );
}

/** What a chart draws from, without the names and dates that change nothing. */
function drawing(chart: Visualization, insight: Insight): string {
  const { source, selectedFields, metrics, filters, sorts, joins, reporting } =
    insight;
  return JSON.stringify([
    chart.visualizationType,
    chart.encoding,
    [source, selectedFields, metrics, filters, sorts, joins, reporting],
  ]);
}

function ChartComparison({
  chartId,
  deleted,
  diff,
  artifacts,
}: {
  chartId: string;
  deleted: boolean;
  diff: PreviewDiff;
  artifacts: DraftArtifacts;
}) {
  const side = (set: ArtifactSet) => {
    const chart = set.visualizations.get(chartId);
    const insight = chart && set.insights.get(chart.insightId);
    return chart && insight ? { chart, insight, set } : undefined;
  };
  const before = side(artifacts.before);
  const after = deleted ? undefined : side(artifacts.after);
  const sourceChanges =
    after && draftChangesSource(after.insight, artifacts.after, diff);
  const unchanged =
    before &&
    after &&
    !sourceChanges &&
    drawing(before.chart, before.insight) ===
      drawing(after.chart, after.insight);
  if (!before && !after) return null;
  return (
    <BeforeAfter
      before={before && !unchanged && <ChartSide {...before} />}
      after={
        after &&
        (sourceChanges ? <SourceChangesToo /> : <ChartSide {...after} />)
      }
    />
  );
}

function ChartSide({
  chart,
  insight,
  set,
}: {
  chart: Visualization;
  insight: Insight;
  set: ArtifactSet;
}) {
  const tables = [
    insight.source.sourceId,
    ...(insight.joins ?? []).map((join) => join.rightTableId),
  ].flatMap((id) => set.tables.get(id) ?? []);
  return (
    <UnsavedVisualizationPreview
      visualization={chart}
      insight={insight}
      dataTable={set.tables.get(insight.source.sourceId)}
      metricLabelFields={tables.flatMap((table) => table.fields ?? [])}
      height={CHART_HEIGHT}
      fallback={
        <p
          className="flex items-center justify-center text-xs text-neutral-fg-subtle"
          style={{ height: CHART_HEIGHT }}
        >
          Couldn&apos;t draw this chart.
        </p>
      }
    />
  );
}

/** One or both sides of a change; the labels show only when there are two. */
export function BeforeAfter({
  before,
  after,
}: {
  before: ReactNode;
  after: ReactNode;
}) {
  const sides = [
    ["Before", before],
    ["After", after],
  ] as const;
  const shown = sides.filter(([, content]) => content);
  return (
    <div className="@container">
      <div
        className={cn("grid gap-2", shown.length > 1 && "@[560px]:grid-cols-2")}
      >
        {shown.map(([label, content]) => (
          <figure
            key={label}
            className="min-w-0 rounded-md bg-neutral-bg p-2 dark:bg-neutral-bg-subtle"
          >
            {/* A deleted item has only a Before, which must not read as new. */}
            {(shown.length > 1 || label === "Before") && (
              <figcaption className="px-1 pb-1 text-[11px] font-medium text-neutral-fg-subtle">
                {label}
              </figcaption>
            )}
            {content}
          </figure>
        ))}
      </div>
    </div>
  );
}

const NOTE_LABELS: Record<NoteChange["change"], string> = {
  added: "New note",
  changed: "Changed note",
  removed: "Removed note",
};

function Notes({ node }: { node: PreviewDirectNode }) {
  return noteChanges(node).map(({ id, change, before, after }) => (
    <section key={id} aria-label={NOTE_LABELS[change]} className="space-y-1.5">
      <h4 className="text-xs font-medium text-neutral-fg">
        {NOTE_LABELS[change]}
      </h4>
      <BeforeAfter
        before={before !== undefined && <NoteText content={before} />}
        after={after !== undefined && <NoteText content={after} />}
      />
    </section>
  ));
}

function NoteText({ content }: { content: string }) {
  if (!content.trim())
    return (
      <p className="px-1 py-2 text-xs text-neutral-fg-subtle">Empty note</p>
    );
  return (
    <MarkdownWidget
      content={content}
      isEditing={false}
      onSave={() => {}}
      onCancel={() => {}}
      className="h-auto px-1 py-1"
    />
  );
}
