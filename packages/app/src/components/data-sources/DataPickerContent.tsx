import { useHostMutation, requestHost } from "@/data/host";
import { useMutation } from "convex/react";
import { queryStatus } from "@/data/query-status";
import { useArtifactList } from "@/data/artifact-lists";
import {
  connectRemoteSource,
  type RemoteResource,
  type SupportedRemoteConnectorId,
} from "@/lib/remote-connector-onboarding";
import { api } from "@dashframe/convex-backend/api";
import type {
  FileSourceConnector,
  RemoteApiConnector,
  SourceType,
} from "@dashframe/engine";
import type { CreateDataSourceInput, UUID } from "@dashframe/types";
import { cmd, COMMAND_PATHS, resultValueByCommandPath } from "@dashframe/types";

import { Button, SectionList } from "@wystack/ui-react";
import { ArrowLeftIcon } from "@wystack/ui-react/icons";
import { useCallback, useMemo, useState } from "react";
import { AddConnectionPanel } from "./AddConnectionPanel";
import { DataSourceList, type DataSourceInfo } from "./DataSourceList";
import { DataTableList } from "./DataTableList";
import {
  RemoteImportUserError,
  RemoteResourceList,
  useRemoteResourceImport,
} from "./RemoteResourceImport";
import { importErrorMessage, useFileTableImport } from "./useFileTableImport";

export interface DataPickerContentProps {
  /**
   * Called when a table is selected (existing or newly uploaded). Resolve
   * to `null` when the selection failed and the caller already reported it;
   * any other value, including `false` or `undefined`, counts as success.
   */
  onTableSelect: (
    tableId: string,
    tableName: string,
  ) => void | Promise<unknown>;
  /**
   * Exclude specific table IDs from selection
   */
  excludeTableIds?: string[];
  /**
   * Optional cancel button handler
   */
  onCancel?: () => void;
  /**
   * Whether to show existing data sources (the "Start from your data" section
   * and its table drill-down). Set false for a connect-only dialog.
   * @default true
   */
  showSources?: boolean;
  /**
   * Only offer these kinds of connection under "Add new data". A caller that
   * imports into one existing source passes its kind, so the picker cannot
   * create a different source and hand back a table from it.
   */
  connectorSourceTypes?: readonly SourceType[];
}

/** Up to this many tables are offered at once; more are browsed by source. */
const MAX_DIRECT_TABLES = 8;

interface RemoteResourceState {
  connectorId: SupportedRemoteConnectorId;
  sourceId: UUID;
  resources: RemoteResource[];
}

/** Several REST sources are normal, so each one goes by its host. */
function sourceName(
  connector: RemoteApiConnector,
  credentials: Record<string, unknown>,
): string {
  return connector.id === "rest"
    ? new URL(String(credentials.endpoint).trim()).hostname
    : connector.name;
}

/**
 * Reusable data picker content for selecting a table.
 *
 * Supports two selection modes:
 * 1. Raw Tables - from data sources (two-level hierarchy)
 * 2. New data upload - via connector pattern (CSV, Notion, etc.)
 *
 * Shared by several flows; find the consumers by its call sites.
 */

export function DataPickerContent({
  onTableSelect,
  excludeTableIds = [],
  onCancel,
  showSources = true,
  connectorSourceTypes,
}: DataPickerContentProps) {
  const dataSourcesQuery = queryStatus(
    useArtifactList({ query: api.app.listDataSources, args: {} }),
  );
  const { data: dataSources = [] } = dataSourcesQuery;
  const dataTablesQuery = queryStatus(
    useArtifactList({ query: api.app.listDataTables, args: {} }),
  );
  const { data: allDataTables = [] } = dataTablesQuery;
  const commitBatch = useMutation(api.app.commitBatch);
  const { mutateAsync: listNotionDatabasesMutation } = useHostMutation(
    "listNotionDatabases",
  );
  const { mutateAsync: listPostgresTablesMutation } =
    useHostMutation("listPostgresTables");
  const { mutateAsync: listBigQueryTablesMutation } =
    useHostMutation("listBigQueryTables");
  const { mutateAsync: listRestTablesMutation } =
    useHostMutation("listRestTables");
  const { mutateAsync: listGa4PropertiesMutation } =
    useHostMutation("listGa4Properties");
  // Local state
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remoteResourceState, setRemoteResourceState] =
    useState<RemoteResourceState | null>(null);
  // Transform sources for DataSourceList
  const dataSourcesInfo: DataSourceInfo[] = useMemo(() => {
    return dataSources.map((source) => {
      const tableCount = allDataTables.filter(
        (t) => t.dataSourceId === source.id,
      ).length;
      return {
        id: source.id,
        name: source.name,
        type: source.type,
        tableCount,
      };
    });
  }, [dataSources, allDataTables]);

  // Filter tables by selected source and exclusions
  const filteredTables = useMemo(() => {
    let tables = allDataTables;

    // Filter by selected source
    if (selectedSourceId) {
      tables = tables.filter((t) => t.dataSourceId === selectedSourceId);
    }

    // Filter out excluded
    tables = tables.filter((t) => !excludeTableIds.includes(t.id));

    // Transform to expected format for DataTableList
    return tables.map((t) => {
      const source = dataSources.find((ds) => ds.id === t.dataSourceId);
      return {
        sourceId: t.dataSourceId,
        sourceName: source?.name || "Unknown",
        tableId: t.id,
        tableName: t.name,
        fieldCount: t.fields?.length || 0,
      };
    });
  }, [allDataTables, selectedSourceId, excludeTableIds, dataSources]);

  const {
    importResource: handleRemoteResourceSelect,
    importingResourceId,
    error: remoteImportError,
    isImported: isRemoteResourceImported,
  } = useRemoteResourceImport({
    sourceId: remoteResourceState?.sourceId ?? null,
    onImported: async (tableId, resource) => {
      const selection = await onTableSelect(tableId, resource.title);
      if (selection === null) {
        throw new RemoteImportUserError(
          "Couldn't open the imported table. Try again.",
        );
      }
    },
  });

  const excludedRemoteResourceIds = useMemo(
    () =>
      new Set(
        allDataTables
          .filter((table) => excludeTableIds.includes(table.id))
          .map((table) => table.table),
      ),
    [allDataTables, excludeTableIds],
  );
  const importedRemoteResourceIds = useMemo(
    () =>
      new Set(
        allDataTables
          .filter(
            (table) => table.dataSourceId === remoteResourceState?.sourceId,
          )
          .map((table) => table.table),
      ),
    [allDataTables, remoteResourceState?.sourceId],
  );
  const selectableRemoteResources = useMemo(
    () =>
      (remoteResourceState?.resources ?? []).filter(
        (resource) =>
          !excludedRemoteResourceIds.has(resource.id) &&
          !importedRemoteResourceIds.has(resource.id) &&
          !isRemoteResourceImported(resource.id),
      ),
    [
      excludedRemoteResourceIds,
      importedRemoteResourceIds,
      isRemoteResourceImported,
      remoteResourceState,
    ],
  );

  // Handle table click
  const handleTableClick = useCallback(
    (tableId: string, tableName: string) => {
      onTableSelect(tableId, tableName);
    },
    [onTableSelect],
  );

  const importFile = useFileTableImport({ excludeTableIds });

  // Handle file selection from connectors (CSV, Excel, etc.)
  const handleFileSelect = useCallback(
    async (connector: FileSourceConnector, file: File) => {
      setError(null);
      try {
        const imported = await importFile(connector, file);
        if (!imported) return;
        // The callback's void contract makes `undefined` a success; `null`
        // explicitly means the caller caught a creation failure.
        const selection = await onTableSelect(
          imported.dataTableId,
          imported.tableName,
        );
        if (selection === null) {
          throw new Error("Couldn't open the imported table. Try again.");
        }
      } catch (err) {
        setError(importErrorMessage(err));
      }
    },
    [importFile, onTableSelect],
  );

  const handleConnect = useCallback(
    async (
      connector: RemoteApiConnector,
      credentials: Record<string, unknown>,
    ) => {
      const listResources = {
        bigquery: listBigQueryTablesMutation,
        notion: listNotionDatabasesMutation,
        postgres: listPostgresTablesMutation,
        rest: listRestTablesMutation,
      };
      const connectorId = connector.id as keyof typeof listResources;
      const list = listResources[connectorId];
      if (!list) {
        throw new Error(`${connector.name} onboarding is not supported yet`);
      }

      setError(null);
      setRemoteResourceState(
        await connectRemoteSource({
          connectorId,
          connectorName: sourceName(connector, credentials),
          credentials,
          addSource: async (input: CreateDataSourceInput) => {
            const id = crypto.randomUUID() as UUID;
            const commands = [
              cmd("CreateDataSource", {
                id,
                type: input.type,
                name: input.name,
                apiKey: input.apiKey,
                connectionString: input.connectionString,
              }),
            ];
            // Settings that are not credentials follow in the same batch.
            if (input.config) {
              commands.push(
                cmd("SetDataSourceConfig", {
                  id,
                  extra: input.config,
                }),
              );
            }
            const batch = await requestHost("commitBatch", { commands });
            const created = resultValueByCommandPath(
              batch,
              COMMAND_PATHS.CreateDataSource,
            ) as { id: string } | undefined;
            if (!created?.id) {
              throw new Error("CreateDataSource did not return an id");
            }
            return created.id as UUID;
          },
          removeSource: async (id) => {
            await commitBatch({
              commands: [cmd("DeleteNode", { id })],
            });
          },
          listResources: (id) => list({ dataSourceId: id }),
        }),
      );
    },
    [
      commitBatch,
      listBigQueryTablesMutation,
      listNotionDatabasesMutation,
      listPostgresTablesMutation,
      listRestTablesMutation,
    ],
  );

  const handleOAuthConnect = useCallback(
    async (connector: RemoteApiConnector, dataSourceId: string) => {
      if (connector.id !== "googleAnalytics") {
        throw new Error(`${connector.name} OAuth onboarding is not supported`);
      }
      setError(null);
      setRemoteResourceState({
        connectorId: "googleAnalytics",
        sourceId: dataSourceId,
        resources: await listGa4PropertiesMutation({ dataSourceId }),
      });
    },
    [listGa4PropertiesMutation],
  );

  const hasDataSources = dataSourcesInfo.length > 0;
  const listsTables =
    filteredTables.length > 0 && filteredTables.length <= MAX_DIRECT_TABLES;
  const addConnectionPanel = (
    <AddConnectionPanel
      error={error}
      onFileSelect={handleFileSelect}
      onConnect={handleConnect}
      onOAuthConnect={handleOAuthConnect}
      sourceTypes={connectorSourceTypes}
      onConvexImport={onTableSelect}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6">
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto pr-2">
        {/* Section: the tables themselves, or their sources when many */}
        {!selectedSourceId && showSources && hasDataSources && (
          <SectionList title="Start from your data">
            {listsTables ? (
              <DataTableList
                tables={filteredTables}
                onTableClick={handleTableClick}
              />
            ) : (
              <DataSourceList
                sources={dataSourcesInfo}
                onSourceClick={setSelectedSourceId}
              />
            )}
          </SectionList>
        )}

        {/* Section: Tables within selected source (Level 2) */}
        {selectedSourceId && (
          <>
            <Button
              label="Back"
              variant="ghost"
              size="sm"
              onClick={() => setSelectedSourceId(null)}
              icon={ArrowLeftIcon}
            />
            <SectionList title="Choose a table">
              <DataTableList
                tables={filteredTables}
                onTableClick={handleTableClick}
              />
            </SectionList>
          </>
        )}

        {/* Section: Add New Source. Keep the wrapper stable so creating the
            first source mid-import does not unmount AddConnectionPanel and
            reset its pending-import lock; only the heading appears when
            sources are shown above it. */}
        {!selectedSourceId && !remoteResourceState && (
          <section className="space-y-3">
            {showSources && hasDataSources && (
              <h4 className="text-sm font-medium text-neutral-fg-subtle">
                Add new data
              </h4>
            )}
            <div className="grid gap-3">{addConnectionPanel}</div>
          </section>
        )}

        {remoteResourceState && !selectedSourceId && (
          <>
            <Button
              label="Choose another connection"
              variant="ghost"
              size="sm"
              onClick={() => {
                setRemoteResourceState(null);
              }}
              icon={ArrowLeftIcon}
            />
            <SectionList title="Choose data to import">
              <RemoteResourceList
                resources={selectableRemoteResources}
                importingResourceId={importingResourceId}
                onSelect={handleRemoteResourceSelect}
                error={remoteImportError}
                emptyMessage="The connection succeeded, but no databases or tables were found."
              />
            </SectionList>
          </>
        )}
      </div>

      {/* Footer */}
      {onCancel && (
        <div className="flex justify-end">
          <Button label="Cancel" variant="outline" onClick={onCancel} />
        </div>
      )}
    </div>
  );
}
