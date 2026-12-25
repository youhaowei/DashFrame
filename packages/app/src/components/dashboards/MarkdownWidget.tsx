import { Button, Textarea, cn } from "@wystack/ui-react";
import { CheckIcon, CloseIcon } from "@wystack/ui-react/icons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";

interface MarkdownWidgetProps {
  content: string;
  isEditing: boolean;
  onSave: (content: string) => void;
  onCancel: () => void;
  /** True while an onSave round-trip is in flight — locks the editor so a
   *  keystroke after Save can't be silently dropped by the delayed close. */
  isSaving?: boolean;
  /** Offered on an empty note while the report is being edited. */
  onStartEditing?: () => void;
  /** Settings of the note, beside Cancel and Save while it is edited. */
  editorSettings?: ReactNode;
  className?: string;
}

export function MarkdownWidget({
  content,
  isEditing,
  onSave,
  onCancel,
  isSaving = false,
  onStartEditing,
  editorSettings,
  className,
}: MarkdownWidgetProps) {
  // Edit buffer — initialized from `content` and synced with external changes
  // (i.e. saved from another session or undo) only while not editing.
  const [value, setValue] = useState(content);
  const prevContentRef = useRef(content);
  const wasEditingRef = useRef(isEditing);
  useEffect(() => {
    if (
      !isEditing &&
      (wasEditingRef.current || prevContentRef.current !== content)
    ) {
      setValue(content);
    }
    prevContentRef.current = content;
    wasEditingRef.current = isEditing;
  }, [content, isEditing]);

  if (isEditing) {
    return (
      <div className={cn("flex h-full flex-col gap-2 p-3", className)}>
        <Textarea
          value={value}
          onChange={(e) => setValue(e.target.value)}
          disabled={isSaving}
          aria-label="Note text (Markdown)"
          className="min-h-20 flex-1 resize-none border-0 text-sm leading-relaxed shadow-inner ring-[0.5px] ring-neutral-border ring-offset-0 focus-visible:ring-1 focus-visible:ring-offset-0 md:text-sm"
          placeholder="Write a note… Markdown works: **bold**, - lists, > quotes"
          autoFocus
        />
        <div className="flex items-center gap-2">
          <div className="mr-auto flex min-w-0">{editorSettings}</div>
          <Button
            label="Cancel"
            variant="ghost"
            size="sm"
            disabled={isSaving}
            onClick={() => {
              setValue(content);
              onCancel();
            }}
          >
            <CloseIcon className="mr-1 h-3 w-3" />
            Cancel
          </Button>
          <Button
            label="Save"
            size="sm"
            disabled={isSaving}
            onClick={() => onSave(value)}
          >
            <CheckIcon className="mr-1 h-3 w-3" />
            Save
          </Button>
        </div>
      </div>
    );
  }

  if (!content.trim()) {
    // An empty note is blank space for readers; editors get a way in.
    return (
      <div className={cn("h-full p-3", className)}>
        {onStartEditing && (
          <button
            type="button"
            onClick={onStartEditing}
            className="flex h-full w-full items-start rounded-md px-1.5 py-1 text-left text-sm text-neutral-fg-subtle transition-colors duration-150 hover:bg-neutral-bg-muted hover:text-neutral-fg focus-visible:ring-1 focus-visible:ring-neutral-ring focus-visible:outline-none motion-reduce:transition-none"
          >
            Write a note…
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "prose prose-sm dark:prose-invert h-full max-w-none overflow-auto px-5 py-4 text-neutral-fg",
        // A reading note on paper, but still a working instrument: a small
        // muted label over body text with room to breathe; no decorative
        // quotes, italics or literal backticks; legible list markers.
        "prose-headings:mt-4 prose-headings:mb-1.5 prose-headings:font-semibold prose-headings:tracking-[-0.005em] prose-h1:text-[15px] prose-h1:text-neutral-fg prose-h2:text-[13px] prose-h2:text-neutral-fg-subtle prose-h3:text-[13px] prose-h3:text-neutral-fg-subtle",
        "prose-p:my-2 prose-p:text-[14px] prose-p:leading-6 prose-ul:my-2 prose-ol:my-2 prose-li:my-0.5 prose-li:text-[14px] prose-li:marker:text-neutral-fg-subtle",
        "prose-blockquote:my-2 prose-blockquote:border-l-2 prose-blockquote:border-neutral-border prose-blockquote:pl-3 prose-blockquote:font-normal prose-blockquote:text-neutral-fg-subtle prose-blockquote:not-italic [&_blockquote_p]:before:content-none [&_blockquote_p]:after:content-none",
        "prose-code:rounded prose-code:bg-neutral-bg-muted prose-code:px-1 prose-code:py-0.5 prose-code:text-[0.85em] prose-code:font-normal prose-code:before:content-none prose-code:after:content-none",
        "[&>:first-child]:mt-0 [&>:last-child]:mb-0",
        className,
      )}
    >
      <ReactMarkdown>{content}</ReactMarkdown>
    </div>
  );
}
