import { AccessCredentialsDialog } from "@/components/access-credentials/AccessCredentialsDialog";
import {
  importErrorMessage,
  useFileTableImport,
} from "@/components/data-sources/useFileTableImport";
import { useAccessCapabilities } from "@/data";
import {
  getConnectorById,
  useRegistryVersion,
} from "@/lib/connectors/registry";
import { matchesFileAccept } from "@/lib/file-accept";
import { useToastStore } from "@/lib/stores";
import { createSampleDashboard } from "@/lib/reports/sample-dashboard";
import type { FileSourceConnector } from "@dashframe/engine";
import { useNavigate } from "@tanstack/react-router";
import { Button, cn } from "@wystack/ui-react";
import { AlertCircleIcon, ArrowRightIcon } from "@wystack/ui-react/icons";
import { type DragEvent, useEffect, useRef, useState } from "react";

/** The one file-backed connector; its catalog entry says what it accepts. */
const LOCAL_FILES_CONNECTOR_ID = "local";
const FILE_ACCEPT = ".csv,.json,text/csv,application/json";

function localFilesConnector(): FileSourceConnector | undefined {
  const connector = getConnectorById(LOCAL_FILES_CONNECTOR_ID);
  return connector?.sourceType === "file"
    ? (connector as FileSourceConnector)
    : undefined;
}

/** Only a drag carrying files is a drop candidate; dragged text is not. */
function carriesFiles(event: DragEvent) {
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

export type WelcomeSession = ReturnType<typeof useWelcomeSession>;

/**
 * What the welcome is doing, held by the reports page rather than the welcome
 * itself. A first import creates Local Files before its table is stored, so the
 * project stops being empty mid-import; the page keeps the welcome up while
 * `held`, and the progress and any failure survive that flip. One synchronous
 * lock covers every way off the welcome — a file, the sample, a blank
 * dashboard — since a second action can land before the first re-renders.
 */
export function useWelcomeSession({
  isCreating,
  onCreateBlank,
  onSampleReady,
}: {
  /** A report is being created elsewhere on the page. */
  isCreating: boolean;
  onCreateBlank: () => Promise<unknown>;
  /**
   * The page opens the sample, not this session: the dashboard is listed
   * before its draft is saved, which takes the welcome off the page.
   */
  onSampleReady: (dashboardId: string) => void;
}) {
  const navigate = useNavigate();
  const importFile = useFileTableImport();
  const { showError } = useToastStore();
  const lockRef = useRef(false);
  // An import that settles after the reader left must not pull them back.
  const activeRef = useRef(true);
  const [importing, setImporting] = useState<string | null>(null);
  const [creatingBlank, setCreatingBlank] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
    };
  }, []);

  const importOne = async (files: FileList | null | undefined) => {
    if (lockRef.current || isCreating) return;
    if (!files || files.length === 0) {
      setError("Drop a CSV or JSON file from your computer.");
      return;
    }
    if (files.length > 1) {
      setError("Drop one file at a time.");
      return;
    }
    const file = files[0]!;
    if (!matchesFileAccept(file, FILE_ACCEPT)) {
      setError(`"${file.name}" isn't a CSV or JSON file.`);
      return;
    }
    const connector = localFilesConnector();
    if (!connector) {
      setError("File import isn't ready yet. Try again in a moment.");
      return;
    }

    lockRef.current = true;
    setError(null);
    setImporting(file.name);
    try {
      const imported = await importFile(connector, file);
      if (!imported || !activeRef.current) return;
      // The table's own page, as after any import into Local Files.
      navigate({
        to: `/data-sources/${imported.dataSourceId}`,
        search: { table: imported.dataTableId },
      } as never);
    } catch (err) {
      setError(importErrorMessage(err));
    } finally {
      lockRef.current = false;
      setImporting(null);
    }
  };

  const createBlank = async () => {
    if (lockRef.current || isCreating) return;
    lockRef.current = true;
    setCreatingBlank(true);
    try {
      await onCreateBlank();
    } finally {
      lockRef.current = false;
      setCreatingBlank(false);
    }
  };

  /** A finished dashboard over made-up orders, with a draft to review. */
  const openSample = async () => {
    if (lockRef.current || isCreating) return;
    const connector = localFilesConnector();
    if (!connector) {
      setError("Sample data isn't ready yet. Try again in a moment.");
      return;
    }
    lockRef.current = true;
    setError(null);
    setLoadingSample(true);
    try {
      onSampleReady(await createSampleDashboard(connector));
    } catch (err) {
      console.error("[WorkspaceWelcome] sample dashboard failed:", err);
      const message = "Couldn't load the sample data. Try again.";
      if (activeRef.current) setError(message);
      else showError(message);
    } finally {
      lockRef.current = false;
      setLoadingSample(false);
    }
  };

  const creating = creatingBlank || isCreating;
  return {
    importing,
    loadingSample,
    creating,
    error,
    busy: importing !== null || loadingSample || creating,
    /** The welcome's own import is running or its failure is showing. */
    held: importing !== null || loadingSample || error !== null,
    importOne,
    openSample,
    createBlank,
  };
}

/**
 * The reports page of a project with nothing in it: the one place the product
 * introduces itself. Data comes first — a file dropped here becomes a table of
 * Local Files, or sample data stands in for one — then the agent connection,
 * then a report with nothing on it.
 */
export function WorkspaceWelcome({ session }: { session: WelcomeSession }) {
  const navigate = useNavigate();
  useRegistryVersion();
  const capabilities = useAccessCapabilities();
  const inputRef = useRef<HTMLInputElement>(null);
  // Entering a child fires dragenter before the parent's dragleave, so a
  // depth count, not a boolean, says whether the pointer is still inside.
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const {
    importing,
    loadingSample,
    creating,
    error,
    busy,
    importOne,
    openSample,
    createBlank,
  } = session;

  const endDrag = () => {
    dragDepth.current = 0;
    setDragging(false);
  };

  // Credentials need a host that can store and verify them; when it cannot,
  // Settings says why and what to change.
  const setUpAgent = () => {
    if (capabilities.data?.canManageCredentials) {
      setAgentOpen(true);
      return;
    }
    navigate({ to: "/settings", hash: "settings-credentials" } as never);
  };

  let zoneLabel = "Drop a CSV or JSON file";
  if (importing) zoneLabel = `Importing ${importing}…`;
  else if (dragging) zoneLabel = "Drop to import";

  return (
    <div className="flex min-h-full items-center justify-center py-8 sm:py-12">
      <div className="w-full max-w-[640px]">
        <div className="mb-7 text-center sm:mb-8">
          <h2 className="text-[26px] leading-9 font-semibold tracking-[-0.035em] text-neutral-fg sm:text-[28px]">
            Welcome to DashFrame
          </h2>
          <p className="mt-2 text-[15px] leading-[22px] tracking-[-0.015em] text-neutral-fg-subtle">
            Dashboards for you and your agents
          </p>
        </div>

        {/* Dashed: the house mark for "choose" — here, a file. */}
        <div
          data-testid="welcome-dropzone"
          data-dragging={dragging || undefined}
          aria-busy={busy || undefined}
          onDragEnter={(event) => {
            if (!carriesFiles(event)) return;
            event.preventDefault();
            dragDepth.current += 1;
            if (!busy) setDragging(true);
          }}
          onDragOver={(event) => {
            if (!carriesFiles(event)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = busy ? "none" : "copy";
          }}
          onDragLeave={() => {
            dragDepth.current = Math.max(0, dragDepth.current - 1);
            if (dragDepth.current === 0) setDragging(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            endDrag();
            importOne(event.dataTransfer?.files);
          }}
          className={cn(
            "flex flex-col items-center justify-center rounded-[14px] border border-dashed px-5 py-8 text-center transition-[background-color,border-color,box-shadow] duration-200 motion-reduce:transition-none sm:min-h-[230px]",
            dragging
              ? "border-neutral-fg/50 bg-neutral-bg-muted dark:bg-neutral-fg/[0.07]"
              : "border-neutral-fg/[0.22] bg-neutral-bg hover:border-neutral-fg/35 dark:bg-neutral-fg/[0.035]",
          )}
        >
          <FilesGlyph lifted={dragging} />
          <p
            className="text-[17px] leading-6 font-[570] tracking-[-0.022em] text-neutral-fg"
            aria-live="polite"
          >
            {zoneLabel}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <Button
              label="Choose file"
              loading={importing !== null}
              disabled={busy}
              onClick={() => inputRef.current?.click()}
            />
            <Button
              variant="outline"
              color="secondary"
              label="Connect a source"
              disabled={busy}
              onClick={() =>
                navigate({
                  to: "/data-sources",
                  search: { addSource: true },
                } as never)
              }
            />
          </div>
          <p className="mt-4 text-[13px] leading-5 text-neutral-fg-subtle">
            No file at hand?{" "}
            <Button
              variant="link"
              label={
                loadingSample ? "Loading sample data…" : "Explore sample data"
              }
              disabled={busy}
              onClick={openSample}
              className="inline-flex h-auto rounded-sm p-0 text-[13px] leading-5 font-normal text-neutral-fg underline decoration-neutral-fg/25 hover:decoration-neutral-fg/60"
            />
          </p>
          <input
            ref={inputRef}
            type="file"
            accept={FILE_ACCEPT}
            aria-label="Choose a CSV or JSON file to import"
            className="sr-only"
            tabIndex={-1}
            disabled={busy}
            onChange={(event) => {
              const input = event.target;
              const files = input.files;
              // Choosing the same file again after a failure still imports.
              importOne(files).finally(() => {
                input.value = "";
              });
            }}
          />
          {error && (
            <p
              role="alert"
              className="mt-4 flex max-w-md items-start gap-1.5 text-left text-[13px] leading-5 text-palette-danger [overflow-wrap:anywhere]"
            >
              <AlertCircleIcon
                aria-hidden
                className="mt-0.5 size-3.5 shrink-0"
              />
              <span>{error}</span>
            </p>
          )}
        </div>

        <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl bg-access-art-canvas px-4 py-4 text-access-art-ink sm:min-h-[84px] sm:flex-nowrap sm:px-5 sm:py-3">
          <span className="inline-flex h-6 shrink-0 items-center rounded-full bg-[var(--access-art-agent)] px-2.5 text-[11px] font-[650] tracking-[0.02em] text-[var(--access-art-tag-fg)]">
            MCP
          </span>
          <div className="min-w-0 flex-1 basis-48">
            <h3 className="text-[15px] leading-[22px] font-semibold tracking-[-0.017em]">
              Connect your agent
            </h3>
            <p className="mt-0.5 text-[13px] leading-5 text-access-art-ink/80">
              Let your AI tools inspect tables and draft dashboards.
            </p>
          </div>
          <Button
            variant="outline"
            color="secondary"
            label="Set up"
            // Until the host says what it can do, a click would guess wrong.
            disabled={capabilities.isLoading}
            aria-haspopup={
              capabilities.data?.canManageCredentials ? "dialog" : undefined
            }
            onClick={setUpAgent}
            className="shrink-0 gap-1.5 border-transparent bg-[var(--access-art-tile)] text-access-art-ink shadow-[0_1px_3px_var(--access-art-shadow),0_0_0_1px_var(--access-art-line)] hover:bg-[var(--access-art-tile)] hover:opacity-90"
          >
            Set up
            <ArrowRightIcon aria-hidden className="size-3.5" />
          </Button>
        </div>

        <div className="mt-7 text-center">
          <Button
            variant="link"
            label={creating ? "Creating…" : "Create a blank dashboard"}
            disabled={busy}
            onClick={createBlank}
            className="inline-flex h-auto rounded-sm p-0 text-[13px] leading-5 font-normal text-neutral-fg-subtle underline decoration-neutral-fg/25 hover:text-neutral-fg hover:decoration-neutral-fg/60"
          />
        </div>
      </div>

      {agentOpen && (
        <AccessCredentialsDialog open={agentOpen} onOpenChange={setAgentOpen} />
      )}
    </div>
  );
}

/** A file over two fanned sheets, from the approved mock; tokens only. */
function FilesGlyph({ lifted }: { lifted: boolean }) {
  return (
    <svg
      viewBox="0 0 96 68"
      fill="none"
      strokeLinejoin="round"
      aria-hidden
      className="mb-3 h-[68px] w-24"
    >
      <g className="fill-neutral-bg-subtle stroke-neutral-fg/20">
        <rect
          x="20"
          y="12"
          width="38"
          height="49"
          rx="5"
          transform="rotate(-15 39 37)"
        />
        <rect
          x="39"
          y="12"
          width="38"
          height="49"
          rx="5"
          transform="rotate(15 58 37)"
        />
      </g>
      <g
        className={cn(
          "fill-neutral-bg stroke-neutral-fg/20 transition-transform duration-200 motion-reduce:transition-none",
          lifted && "-translate-y-1",
        )}
      >
        <path d="M32 4h24l13 13v37a5 5 0 0 1-5 5H32a5 5 0 0 1-5-5V9a5 5 0 0 1 5-5Z" />
        <path d="M56 4v9a4 4 0 0 0 4 4h9" className="fill-neutral-bg-subtle" />
        <path
          d="M48 43V25m-7 7 7-7 7 7"
          strokeWidth="2"
          strokeLinecap="round"
          className="stroke-neutral-fg"
        />
      </g>
    </svg>
  );
}
