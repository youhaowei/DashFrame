import { chartNamesPhrase } from "@/components/dashboards/NoteCharts";
import type { PreviewDiff } from "@dashframe/types";
import { Alert, AlertDescription } from "@wystack/ui-react";
import { AlertCircleIcon } from "@wystack/ui-react/icons";
import ReactMarkdown from "react-markdown";

/**
 * Notes the draft leaves as they are while changing the charts they are about.
 * It does not block publishing: the note may still hold, and it is marked on
 * the dashboard until someone rewrites or confirms it.
 */
export function DraftOutdatedNotes({ diff }: { diff: PreviewDiff }) {
  return diff.outdatedNotes?.map((note) => (
    <Alert
      key={`${note.dashboardId}:${note.noteId}`}
      color="warning"
      role="status"
      className="isolate"
    >
      <AlertCircleIcon aria-hidden />
      <AlertDescription className="text-neutral-fg">
        <p className="font-medium">
          This draft changes {chartNamesPhrase(note.chartNames)}, but not this
          note on “{note.dashboardName}”. Check that the note still holds:
        </p>
        <div className="prose prose-sm dark:prose-invert max-h-32 max-w-none overflow-auto text-[13px] text-neutral-fg-subtle prose-headings:my-1 prose-headings:text-[13px] prose-p:my-1">
          <ReactMarkdown>{note.content}</ReactMarkdown>
        </div>
      </AlertDescription>
    </Alert>
  ));
}
