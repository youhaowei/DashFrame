import { useMutation } from "convex/react";
import { VisualizationDisplay } from "@/components/visualizations/VisualizationDisplay";
import { api } from "@dashframe/convex-backend/api";
import {
  type DashboardControl,
  type DashboardItemOverrides,
  type DashboardItem as DashboardItemType,
  type OutdatedNoteChart,
  cmd,
  restoreDashboardItemCommand,
  type UUID,
} from "@dashframe/types";
import { groupHoverAndFocusWithinReveal } from "@dashframe/ui";

import { Button, cn } from "@wystack/ui-react";
import {
  ChartIcon,
  TableIcon,
  DeleteIcon,
  DragHandleIcon,
  EditIcon,
} from "@wystack/ui-react/icons";
import { useState } from "react";
import { toast } from "sonner";
import { PutTileChartOnShelfButton } from "@/components/shelf/sources";
import {
  ARRANGE_KEYS,
  type ArrangeKey,
} from "@/lib/dashboards/keyboard-arrange";
import { MarkdownWidget } from "./MarkdownWidget";
import { NoteChartsPicker, OutdatedNoteNotice } from "./NoteCharts";
import { OverridePopover } from "./OverridePopover";

interface DashboardItemProps {
  item: DashboardItemType;
  dashboardId: string;
  isEditable: boolean;
  /**
   * Effective overrides for this cell, produced by merging the item's saved
   * `overrides` with any active dashboard controls.  When present this
   * replaces `item.overrides` as the override source for `VisualizationDisplay`.
   * When absent, the item's own saved `overrides` are used as before.
   */
  effectiveOverrides?: DashboardItemOverrides;
  /**
   * Dashboard-level controls passed down from DashboardGrid.  Used by the
   * OverridePopover to derive field-bound state and offer bind/unbind affordances.
   */
  controls?: DashboardControl[];
  /** Every item on the dashboard, so a note can name the charts it is about. */
  dashboardItems?: readonly DashboardItemType[];
  /** For a note: the charts that changed after it was written. */
  outdatedCharts?: readonly OutdatedNoteChart[];
  /** Opens the tile's chart for editing, as a tab in the report. */
  onEditChart?: (visualizationId: string) => void;
  /**
   * The grid lets this tile move and resize now. False while the report is
   * read-only or the window is too narrow for the author's layout.
   */
  canArrange?: boolean;
  /**
   * Moves the tile one step (or resizes it, with Shift) from its handle by
   * keyboard, so arranging a report does not need a pointer.
   */
  onArrangeByKey?: (itemId: string, key: ArrangeKey, resize: boolean) => void;
  className?: string;
  // Props passed by react-grid-layout
  style?: React.CSSProperties;
  onMouseDown?: React.MouseEventHandler;
  onMouseUp?: React.MouseEventHandler;
  onTouchEnd?: React.TouchEventHandler;
}

const toolGroup =
  "flex items-center gap-0.5 rounded-md bg-gallery-paper/95 p-0.5 shadow-[var(--shadow-xs)]";
const toolButton = "h-6 w-6 text-neutral-fg-subtle hover:text-neutral-fg";

export function DashboardItem({
  item,
  dashboardId,
  isEditable,
  effectiveOverrides,
  controls = [],
  dashboardItems = [],
  outdatedCharts = [],
  onEditChart,
  canArrange = isEditable,
  onArrangeByKey,
  className,
  style,
  onMouseDown,
  onMouseUp,
  onTouchEnd,
  ...props
}: DashboardItemProps) {
  const [isEditingContent, setIsEditingContent] = useState(false);
  const commitBatch = useMutation(api.app.commitBatch);
  const [isSavingContent, setIsSavingContent] = useState(false);
  const confirmNote = useMutation(api.notes.confirm);
  const [isConfirmingNote, setIsConfirmingNote] = useState(false);
  // The charts chosen in the open note editor; saved together with its text.
  const [aboutItemIds, setAboutItemIds] = useState(item.aboutItemIds);

  // The changed charts as they were when the editor opened. One that changes
  // while the person writes has not been read, so saving must not clear it.
  const [reviewedCharts, setReviewedCharts] = useState(outdatedCharts);

  const startEditingNote = () => {
    setReviewedCharts(outdatedCharts);
    setAboutItemIds(item.aboutItemIds);
    setIsEditingContent(true);
  };

  const confirmOutdatedNote = (charts: readonly OutdatedNoteChart[]) =>
    confirmNote({
      dashboardId,
      noteId: item.id,
      charts: [...charts],
    });

  const handleConfirmNote = async () => {
    setIsConfirmingNote(true);
    try {
      await confirmOutdatedNote(outdatedCharts);
    } catch {
      toast.error("Couldn't update the note");
    } finally {
      setIsConfirmingNote(false);
    }
  };

  const handleRemove = async () => {
    // Snapshot the tile before it leaves the report, so Undo restores it.
    const removed = item;
    try {
      await commitBatch({
        commands: [
          cmd("RemoveDashboardItem", {
            dashboardId: dashboardId as UUID,
            itemId: removed.id,
          }),
        ],
      });
    } catch {
      toast.error("Couldn't remove the item");
      return;
    }
    // One restore at a time: a second click while it runs, or after it
    // landed, does nothing. A failed restore offers Retry, since the toast
    // that held Undo has closed.
    let restoring = false;
    const restore = () => {
      if (restoring) return;
      restoring = true;
      commitBatch({
        commands: [restoreDashboardItemCommand(dashboardId, removed)],
      }).catch(() => {
        restoring = false;
        toast.error("Couldn't restore the item", {
          duration: Infinity,
          action: { label: "Retry", onClick: restore },
        });
      });
    };
    toast(removed.type === "markdown" ? "Note removed" : "Chart removed", {
      duration: 5000,
      action: { label: "Undo", onClick: restore },
    });
  };

  const handleSaveContent = async (content: string) => {
    setIsSavingContent(true);
    try {
      await commitBatch({
        commands: [
          cmd("UpdateDashboardItem", {
            dashboardId: dashboardId as UUID,
            itemId: item.id,
            updates: {
              content,
              ...(aboutItemIds !== item.aboutItemIds
                ? { aboutItemIds: aboutItemIds ?? null }
                : {}),
            },
          }),
        ],
      });
      // Saving the text as it was is a decision that it still holds. New text
      // clears the mark by itself.
      if (reviewedCharts.length > 0 && content === item.content)
        await confirmOutdatedNote(reviewedCharts);
    } catch {
      // Keep the editor open on failure so the user's text isn't lost.
      toast.error("Couldn't save the note");
      return;
    } finally {
      setIsSavingContent(false);
    }
    setIsEditingContent(false);
  };

  return (
    <div
      data-dashframe-widget-id={item.id}
      className={cn(
        // A sheet of paper on the report's gallery canvas: lifted by
        // elevation alone, no border box; hover lifts it a little further.
        "group relative flex h-full w-full flex-col overflow-hidden rounded-gallery bg-gallery-paper shadow-[var(--shadow-sm)] transition-shadow duration-200 hover:shadow-[var(--shadow-md)] focus-within:shadow-[var(--shadow-md)] motion-reduce:transition-none",
        canArrange && "outline-1 -outline-offset-1 outline-neutral-fg/15",
        className,
      )}
      style={style}
      onMouseDown={onMouseDown}
      onMouseUp={onMouseUp}
      onTouchEnd={onTouchEnd}
      {...props}
    >
      {/* Tile actions, on hover or keyboard focus, beside the move handle. The
          handle stays while the tile can move, so edit mode shows itself. */}
      {isEditable && !isEditingContent && (
        <div className="absolute top-3 right-3 z-20 flex items-center gap-1">
          {/* Presses on the actions must not start a grid drag. */}
          <div
            className={cn(
              toolGroup,
              "transition-opacity duration-150 motion-reduce:transition-none [@media(hover:none)]:opacity-100",
              groupHoverAndFocusWithinReveal,
            )}
            onMouseDown={(e) => e.stopPropagation()}
          >
            {item.type === "visualization" && item.visualizationId && (
              <Button
                label={
                  item.view === "table" ? "Show as chart" : "Show as table"
                }
                icon={item.view === "table" ? ChartIcon : TableIcon}
                iconOnly
                variant="ghost"
                size="sm"
                className={toolButton}
                onClick={() => {
                  commitBatch({
                    commands: [
                      cmd("UpdateDashboardItem", {
                        dashboardId: dashboardId as UUID,
                        itemId: item.id,
                        updates: {
                          view: item.view === "table" ? "chart" : "table",
                        },
                      }),
                    ],
                  }).catch(() => toast.error("Couldn't change the tile view"));
                }}
              />
            )}
            {item.type === "markdown" && (
              <Button
                label="Edit note"
                icon={EditIcon}
                iconOnly
                variant="ghost"
                size="sm"
                className={toolButton}
                onClick={startEditingNote}
              />
            )}
            {item.type === "visualization" &&
              item.visualizationId &&
              onEditChart && (
                <Button
                  label="Edit chart"
                  icon={EditIcon}
                  iconOnly
                  variant="ghost"
                  size="sm"
                  className={toolButton}
                  onClick={() => onEditChart(item.visualizationId!)}
                />
              )}
            {item.type === "visualization" && item.visualizationId && (
              <PutTileChartOnShelfButton
                visualizationId={item.visualizationId}
                className={toolButton}
              />
            )}
            {/* Tile overrides sit with the other tile actions. Editors only:
              the commands behind them persist, which viewers may not do. */}
            {item.type === "visualization" && (
              <OverridePopover
                item={item}
                dashboardId={dashboardId}
                controls={controls}
                effectiveOverrides={effectiveOverrides}
                onEditChart={onEditChart}
              />
            )}
            <Button
              label="Remove item"
              icon={DeleteIcon}
              iconOnly
              variant="ghost"
              size="sm"
              className="h-6 w-6 text-neutral-fg-subtle hover:bg-palette-danger/10 hover:text-palette-danger"
              onClick={handleRemove}
            />
          </div>
          {canArrange && (
            <button
              type="button"
              className="grid-drag-handle flex h-7 w-7 cursor-move items-center justify-center rounded-md bg-gallery-paper/95 text-neutral-fg-subtle shadow-[var(--shadow-xs)] hover:bg-neutral-bg-muted hover:text-neutral-fg focus-visible:ring-2 focus-visible:ring-palette-primary focus-visible:outline-none"
              title="Drag to move. Arrow keys move; Shift+arrow keys resize."
              aria-label="Move or resize item"
              aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight"
              onKeyDown={(event) => {
                if (!onArrangeByKey || !ARRANGE_KEYS.includes(event.key))
                  return;
                event.preventDefault();
                onArrangeByKey(
                  item.id,
                  event.key as ArrangeKey,
                  event.shiftKey,
                );
              }}
            >
              <DragHandleIcon className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {item.type === "markdown" ? (
          <>
            <div className="min-h-0 flex-1">
              <MarkdownWidget
                content={item.content || ""}
                isEditing={isEditingContent}
                onSave={handleSaveContent}
                onCancel={() => setIsEditingContent(false)}
                isSaving={isSavingContent}
                onStartEditing={isEditable ? startEditingNote : undefined}
                editorSettings={
                  isEditingContent && (
                    <NoteChartsPicker
                      items={dashboardItems}
                      value={aboutItemIds}
                      onChange={setAboutItemIds}
                      disabled={isSavingContent}
                    />
                  )
                }
              />
            </div>
            {outdatedCharts.length > 0 && !isEditingContent && (
              <OutdatedNoteNotice
                items={dashboardItems}
                charts={outdatedCharts}
                onEdit={startEditingNote}
                onConfirm={() => void handleConfirmNote()}
                confirming={isConfirmingNote}
              />
            )}
          </>
        ) : (
          <div
            className={cn(
              "h-full w-full",
              item.view === "table" && "overflow-y-auto",
            )}
          >
            <VisualizationDisplay
              visualizationId={item.visualizationId}
              overrides={effectiveOverrides ?? item.overrides}
              reportId={dashboardId}
              tileView={item.view}
            />
          </div>
        )}
      </div>
    </div>
  );
}
