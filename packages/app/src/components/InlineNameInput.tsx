import { api } from "@dashframe/convex-backend/api";
import { cmd, type UUID } from "@dashframe/types";
import { cn } from "@wystack/ui-react";
import { useMutation } from "convex/react";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";

/**
 * An artifact's name, renamed in place: saved on Enter or when focus leaves,
 * dropped on Escape. An empty name keeps the saved one.
 */
export function InlineNameInput({
  id,
  name: currentName,
  label,
  placeholder,
  failureMessage,
  className,
}: {
  id: UUID;
  name: string;
  label: string;
  placeholder: string;
  failureMessage: string;
  className?: string;
}) {
  const commitBatch = useMutation(api.app.commitBatch);
  const inputId = useId();
  const [name, setName] = useState(currentName);
  const [savedName, setSavedName] = useState(currentName);
  // A rename from elsewhere replaces the field unless it holds an edit.
  if (currentName !== savedName) {
    setSavedName(currentName);
    if (name === savedName) setName(currentName);
  }

  const cancelRef = useRef(false);

  const save = () => {
    if (cancelRef.current) {
      cancelRef.current = false;
      setName(currentName);
      return;
    }
    const next = name.trim();
    if (!next || next === currentName) {
      setName(currentName);
      return;
    }
    commitBatch({
      commands: [cmd("RenameNode", { id, name: next })],
    }).catch(() => {
      toast.error(failureMessage);
      setName((shown) => (shown === next ? currentName : shown));
    });
  };

  return (
    <>
      <label className="sr-only" htmlFor={inputId}>
        {label}
      </label>
      <input
        id={inputId}
        value={name}
        onChange={(event) => setName(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          // Enter also picks an input method's candidate, mid-name.
          if (event.key === "Enter" && !event.nativeEvent.isComposing)
            event.currentTarget.blur();
          if (event.key === "Escape") {
            cancelRef.current = true;
            event.currentTarget.blur();
          }
        }}
        placeholder={placeholder}
        className={cn(
          "min-w-16 truncate rounded-sm bg-transparent px-1 font-semibold text-neutral-fg outline-none transition-colors duration-150 placeholder:text-neutral-fg-subtle hover:bg-neutral-fg/[0.05] focus-visible:ring-2 focus-visible:ring-neutral-ring motion-reduce:transition-none",
          className,
        )}
      />
    </>
  );
}
