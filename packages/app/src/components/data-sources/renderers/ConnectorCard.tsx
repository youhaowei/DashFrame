import type { BaseConnector, FileSourceConnector } from "@dashframe/engine";
import { Button, cn, FieldError, Spinner } from "@wystack/ui-react";
import { GoogleSignInButton } from "../GoogleSignInButton";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ImportIcon,
} from "@wystack/ui-react/icons";
import { lazy, Suspense, useState } from "react";
import { matchesFileAccept } from "@/lib/file-accept";

const ConnectorIcon = lazy(() =>
  import("./ConnectorIcon").then((mod) => ({ default: mod.ConnectorIcon })),
);

interface ConnectorCardProps {
  /** The connector to render */
  connector: BaseConnector;
  /** Whether this connector's setup form is open. */
  expanded?: boolean;
  /**
   * Toggle handler for the disclosure header. Omit to render a static row —
   * the header stops being a button and only the icon, name and description
   * show. That is what the panel does once a connector has been picked: the
   * row still says what is being set up, but it is no longer a choice.
   */
  onToggle?: () => void;
  /** Called when a file is selected (file connectors only) */
  onFileSelect?: (file: File) => void;
  /** Called when connect button is clicked (remote-api connectors only) */
  onConnect?: () => void;
  /** Name of the file being imported; the file well shows it and is locked. */
  importingFile?: string;
  /** Whether an action is in progress */
  isLoading?: boolean;
  /** Error message to display */
  submitError?: string | null;
  /** Why this server cannot start setup; disables the connect action. */
  unavailableReason?: string;
  /** The sign-in page, offered as a link when the browser opened no window for it. */
  signInUrl?: string;
  /** Form fields to render (passed as children from TanStack Form) */
  children?: React.ReactNode;
}

/**
 * One connector in the "add data" list: a row you can open.
 *
 * The setup form lives behind the disclosure on purpose. Rendering every
 * connector's credential fields at once turns first run into a wall of API-key
 * and connection-string inputs before the reader has chosen anything, and a
 * form for a source you are not using answers no question — picking the source
 * is the decision, filling it in is the next one.
 *
 * @example
 * ```tsx
 * <ConnectorCard
 *   connector={csvConnector}
 *   expanded={openId === csvConnector.id}
 *   onToggle={() => setOpenId(csvConnector.id)}
 *   onFileSelect={(file) => handleFile(file)}
 * >
 *   {formFields}
 * </ConnectorCard>
 * ```
 */
export function ConnectorCard({
  connector,
  expanded = false,
  onToggle,
  onFileSelect,
  onConnect,
  importingFile,
  isLoading,
  submitError,
  unavailableReason,
  signInUrl,
  children,
}: ConnectorCardProps) {
  const isFileConnector = connector.sourceType === "file";
  const fileConnector = isFileConnector
    ? (connector as FileSourceConnector)
    : null;
  const isOAuth = connector.authKind === "oauth";
  const unavailableId = unavailableReason
    ? `${connector.id}-unavailable`
    : undefined;

  // "Local Files" is where uploads land; the action here is the upload.
  const title = isFileConnector ? "Upload a file" : connector.name;

  const identity = (
    <>
      <Suspense fallback={<span className="inline-block h-5 w-5 shrink-0" />}>
        <ConnectorIcon svg={connector.icon} className="h-5 w-5 shrink-0" />
      </Suspense>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-neutral-fg">
          {title}
        </span>
        {connector.description && (
          <span className="block truncate text-xs text-neutral-fg-subtle">
            {connector.description}
          </span>
        )}
      </span>
    </>
  );

  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  const [dragging, setDragging] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);
  const isImporting = importingFile !== undefined;
  const chooseFile = (file: File) => {
    setDropError(null);
    onFileSelect?.(file);
  };

  return (
    <div
      className={cn(
        "rounded-[var(--inner-radius)]",
        // A choice in the list is a flat row; once open, the row and its form
        // share one tinted surface, never a box inside a box.
        (expanded || !onToggle) &&
          "bg-neutral-bg-subtle dark:bg-neutral-fg/[0.035]",
      )}
    >
      {onToggle ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="flex w-full items-center gap-3 rounded-[var(--inner-radius)] px-3 py-2.5 text-left transition-colors duration-150 outline-none hover:bg-neutral-bg-subtle focus-visible:ring-2 focus-visible:ring-neutral-ring motion-reduce:transition-none dark:hover:bg-neutral-fg/[0.05]"
        >
          {identity}
          <Chevron className="h-4 w-4 shrink-0 text-neutral-fg-subtle" />
        </button>
      ) : (
        <div className="flex w-full items-center gap-3 px-3 py-2.5">
          {identity}
        </div>
      )}

      {expanded && (
        <div className="space-y-4 px-3 pb-3">
          {/* Form fields passed as children (TanStack Form Field components) */}
          {children}

          {/* File input for file connectors */}
          {isFileConnector && (
            // A drop target as well as a picker: a hairline-dashed well, the
            // one place on the panel that takes a file.
            <label
              aria-busy={isImporting || undefined}
              onDragOver={(event) => {
                if (isImporting) return;
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                const files = event.dataTransfer.files;
                if (!files || files.length === 0 || isImporting) return;
                if (files.length > 1) {
                  setDropError("Drop one file at a time.");
                  return;
                }
                const dropped = files[0]!;
                if (!matchesFileAccept(dropped, fileConnector?.accept)) {
                  setDropError(
                    `Unsupported file type. Expected ${fileConnector?.accept}.`,
                  );
                  return;
                }
                chooseFile(dropped);
              }}
              className={cn(
                "flex flex-col items-center justify-center gap-1 rounded-[var(--inner-radius)] border border-dashed px-6 py-7 text-center text-[13px] transition-colors duration-150 has-focus-visible:ring-2 has-focus-visible:ring-neutral-ring motion-reduce:transition-none",
                isImporting ? "border-neutral-border" : "cursor-pointer",
                dragging && "border-palette-primary bg-neutral-bg-muted",
                !dragging &&
                  !isImporting &&
                  "border-neutral-border hover:bg-neutral-bg-muted dark:hover:bg-neutral-fg/[0.05]",
              )}
            >
              {isImporting ? (
                <Spinner size="sm" className="mb-1" aria-hidden />
              ) : (
                <ImportIcon
                  aria-hidden
                  className="mb-1 size-5 text-neutral-fg-subtle"
                />
              )}
              <span
                className="max-w-full font-medium [overflow-wrap:anywhere] text-neutral-fg"
                aria-live="polite"
              >
                {isImporting ? `Importing ${importingFile}…` : "Choose a file"}
              </span>
              <span className="text-xs text-neutral-fg-subtle">
                {isImporting
                  ? "A large file can take half a minute."
                  : "or drop a file here"}
              </span>
              {fileConnector?.helperText && (
                <span className="mt-2 max-w-sm text-xs text-neutral-fg-subtle">
                  {fileConnector.helperText}
                </span>
              )}
              <input
                type="file"
                aria-label="Choose a file"
                accept={fileConnector?.accept}
                className="sr-only"
                disabled={isImporting}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    chooseFile(file);
                    e.target.value = "";
                  }
                }}
              />
            </label>
          )}

          {/* Connect button for remote-api connectors */}
          {connector.sourceType === "remote-api" && isOAuth && (
            <GoogleSignInButton
              onClick={() => onConnect?.()}
              waiting={Boolean(isLoading)}
              disabled={Boolean(unavailableReason)}
              signInUrl={signInUrl}
              aria-describedby={unavailableId}
              className="w-full"
            />
          )}
          {connector.sourceType === "remote-api" && !isOAuth && (
            <Button
              label={isLoading ? "Connecting..." : "Connect"}
              onClick={onConnect}
              disabled={isLoading || Boolean(unavailableReason)}
              aria-describedby={unavailableId}
              className="w-full"
            />
          )}

          {unavailableReason && (
            <p
              id={`${connector.id}-unavailable`}
              className="text-xs text-neutral-fg-subtle"
            >
              {unavailableReason}
            </p>
          )}

          {/* Submit-level error */}
          {(dropError || submitError) && (
            <FieldError errors={[{ message: dropError ?? submitError! }]} />
          )}
        </div>
      )}
    </div>
  );
}
