import { Ga4SignInAgain } from "@/components/data-sources/Ga4SignInAgain";
import {
  RemoteResourceList,
  useRemoteResourceImport,
} from "@/components/data-sources/RemoteResourceImport";
import { useHostMutation } from "@/data/host";
import type { RemoteResource } from "@/lib/remote-connector-onboarding";
import { restFailureMessage } from "@dashframe/connector-rest/src/failures";
import type { UUID } from "@dashframe/types";
import { CONNECTOR_SIGN_IN_EXPIRED } from "@dashframe/types";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Spinner,
} from "@wystack/ui-react";
import { useEffect, useState } from "react";

type ListingState =
  | { status: "loading" }
  | { status: "ready"; resources: RemoteResource[] }
  | { status: "sign-in-expired" }
  | { status: "failed"; message?: string };

/** Connector kinds that can list more of their tables for an existing source. */
export const LISTABLE_REMOTE_CONNECTORS = [
  "bigquery",
  "googleAnalytics",
  "notion",
  "postgres",
  "rest",
] as const;
type ListableConnectorId = (typeof LISTABLE_REMOTE_CONNECTORS)[number];

export function isListableRemoteConnector(
  type: string,
): type is ListableConnectorId {
  return (LISTABLE_REMOTE_CONNECTORS as readonly string[]).includes(type);
}

export interface ImportTablesDialogProps {
  open: boolean;
  onClose: () => void;
  sourceId: UUID;
  sourceType: ListableConnectorId;
  /** Resource ids this source already has a table for. */
  importedResourceIds: ReadonlySet<string>;
  onImported: (tableId: UUID) => void;
}

/**
 * Adds another table from a connected remote source: lists what the source
 * offers that is not a table yet, and imports the chosen one.
 */
export function ImportTablesDialog({
  open,
  onClose,
  ...props
}: ImportTablesDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex max-h-[80vh] max-w-md flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>Import a table</DialogTitle>
          <DialogDescription>
            Each one becomes a table you can build dashboards on.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted only while open, so every opening lists afresh. */}
        {open && <ImportTablesBody {...props} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function ImportTablesBody({
  sourceId,
  sourceType,
  importedResourceIds,
  onImported,
  onClose,
}: Omit<ImportTablesDialogProps, "open">) {
  const { mutateAsync: listGa4Properties } =
    useHostMutation("listGa4Properties");
  const { mutateAsync: listNotionDatabases } = useHostMutation(
    "listNotionDatabases",
  );
  const { mutateAsync: listPostgresTables } =
    useHostMutation("listPostgresTables");
  const { mutateAsync: listBigQueryTables } =
    useHostMutation("listBigQueryTables");
  const { mutateAsync: listRestTables } = useHostMutation("listRestTables");
  const [state, setState] = useState<ListingState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    const list = {
      bigquery: listBigQueryTables,
      googleAnalytics: listGa4Properties,
      notion: listNotionDatabases,
      postgres: listPostgresTables,
      rest: listRestTables,
    }[sourceType];
    list({ dataSourceId: sourceId }).then(
      (resources) => {
        if (current) setState({ status: "ready", resources });
      },
      (cause: unknown) => {
        if (!current) return;
        setState(
          cause instanceof Error && cause.message === CONNECTOR_SIGN_IN_EXPIRED
            ? { status: "sign-in-expired" }
            : { status: "failed", message: restFailureMessage(cause) },
        );
      },
    );
    return () => {
      // Ignore a response that lands after closing or a retry.
      current = false;
    };
  }, [
    attempt,
    listBigQueryTables,
    listGa4Properties,
    listNotionDatabases,
    listPostgresTables,
    listRestTables,
    sourceId,
    sourceType,
  ]);

  const { importResource, importingResourceId, error } =
    useRemoteResourceImport({
      sourceId,
      onImported: (tableId) => {
        onImported(tableId);
        onClose();
      },
    });

  if (state.status === "loading") {
    return (
      <p className="flex items-center gap-2 text-sm text-neutral-fg-subtle">
        <Spinner size="sm" aria-hidden />
        Loading…
      </p>
    );
  }
  if (state.status === "sign-in-expired") {
    return (
      <Ga4SignInAgain
        sourceId={sourceId}
        onSignedIn={() => {
          setState({ status: "loading" });
          setAttempt((value) => value + 1);
        }}
      />
    );
  }
  if (state.status === "failed") {
    return (
      <div role="alert" className="space-y-3">
        <div>
          <p className="text-sm font-medium text-neutral-fg">
            Couldn&apos;t load what this source offers.
          </p>
          <p className="mt-1 text-sm text-neutral-fg-subtle">
            {state.message ?? "Check your connection and try again."}
          </p>
        </div>
        <Button
          variant="outline"
          label="Try again"
          onClick={() => {
            setState({ status: "loading" });
            setAttempt((value) => value + 1);
          }}
        />
      </div>
    );
  }

  // The row being imported keeps its progress even once its table appears.
  const available = state.resources.filter(
    (resource) =>
      !importedResourceIds.has(resource.id) ||
      resource.id === importingResourceId,
  );
  return (
    <div className="min-h-0 overflow-y-auto">
      <RemoteResourceList
        resources={available}
        importingResourceId={importingResourceId}
        onSelect={(resource) => void importResource(resource)}
        error={error}
        emptyMessage="Everything this source offers is already a table here."
      />
    </div>
  );
}
