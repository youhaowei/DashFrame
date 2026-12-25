import { ConnectorIcon } from "@/components/data-sources/renderers/ConnectorIcon";
import { SavedMetricsList } from "@/components/shelf/sources";
import type { AnyConnector } from "@dashframe/engine";
import type { DataSource, DataTable } from "@dashframe/types";
import { OverlayScrollArea, WorkbenchPaneHeader } from "@dashframe/ui";
import { DatabaseIcon } from "@wystack/ui-react/icons";
import type { ReactNode } from "react";

const DATE_TIME = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function formatTime(epochMs: number | undefined): string | null {
  return epochMs ? DATE_TIME.format(epochMs) : null;
}

/** A label above its value, as every pane control reads. */
function Setting({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <dt className="text-[11px] text-neutral-fg-subtle">{label}</dt>
      <dd className="min-w-0 text-xs break-words text-neutral-fg">
        {children}
      </dd>
    </div>
  );
}

/** What is stored to reach the source, never the stored value itself. */
function describeCredentials(
  source: DataSource,
  connector: AnyConnector | null | undefined,
): string {
  if (connector?.authKind === "oauth") return "Account sign-in";
  if (source.config.hasApiKey) return "API key stored";
  if (source.config.hasConnectionString) return "Connection string stored";
  return "None stored";
}

/** Connector settings worth showing, named as the setup form names them. */
const SETTING_LABELS = [
  ["endpoint", "Address"],
  ["defaultSchema", "Default schema"],
  ["projectId", "Project ID"],
  ["dataset", "Dataset"],
  ["dailyTables", "Days to load from daily tables"],
] as const;

export interface SourceConfigPaneProps {
  source: DataSource;
  /** Undefined until the connector registry hydrates. */
  connector: AnyConnector | null | undefined;
  /** The open table, for its file or refresh history. */
  table: DataTable | null;
  /** When the open table's data was last loaded. */
  lastRefreshedAt?: number;
  /**
   * Edits the source's name; shown only with a table open, when the header
   * names that table instead.
   */
  nameEditor?: ReactNode;
}

/**
 * The left pane of a data source: how the source is reached and kept current.
 * Only facts the source records are shown; a row with nothing behind it is
 * left out rather than filled with a placeholder.
 */
export function SourceConfigPane({
  source,
  connector,
  table,
  lastRefreshedAt,
  nameEditor,
}: SourceConfigPaneProps) {
  const refreshMode = source.type === "convex" ? "Live subscription" : "Manual";
  const isFile = connector?.sourceType === "file";
  const settings = SETTING_LABELS.flatMap(([key, label]) => {
    const value = source.config[key];
    return typeof value === "string" ? [{ label, value }] : [];
  });
  const refreshedAt = formatTime(lastRefreshedAt ?? table?.lastFetchedAt);

  return (
    <div className="flex h-full flex-col bg-neutral-bg text-xs">
      <WorkbenchPaneHeader title="Source">{null}</WorkbenchPaneHeader>
      <OverlayScrollArea className="min-h-0 flex-1">
        <dl className="space-y-4 px-3.5 pb-4">
          {table && nameEditor && <Setting label="Name">{nameEditor}</Setting>}
          <Setting label="Connection">
            <span className="flex items-center gap-1.5">
              {connector ? (
                <ConnectorIcon
                  svg={connector.icon}
                  className="h-3.5 w-3.5 shrink-0"
                />
              ) : (
                <DatabaseIcon
                  aria-hidden
                  className="h-3.5 w-3.5 shrink-0 text-neutral-fg-subtle"
                />
              )}
              {source.type === "convex"
                ? "Convex"
                : (connector?.name ?? source.type)}
            </span>
          </Setting>

          {!isFile && (
            <Setting label="Credentials">
              {describeCredentials(source, connector)}
            </Setting>
          )}

          {settings.map(({ label, value }) => (
            <Setting key={label} label={label}>
              {value}
            </Setting>
          ))}

          {isFile && table && (
            <Setting label="File">
              <span className="font-mono">{table.table}</span>
            </Setting>
          )}

          {isFile && table && (
            <Setting label="Added">{formatTime(table.createdAt)}</Setting>
          )}

          {isFile &&
            table?.lastFetchedAt !== undefined &&
            formatTime(table.lastFetchedAt) !== formatTime(table.createdAt) && (
              <Setting label="Updated">
                {formatTime(table.lastFetchedAt)}
              </Setting>
            )}

          {!isFile && table && (
            <Setting label="Refresh">
              {refreshedAt
                ? `${refreshMode} · last ${refreshedAt}`
                : refreshMode}
            </Setting>
          )}

          {!isFile && (
            <Setting label="Connected">{formatTime(source.createdAt)}</Setting>
          )}
        </dl>
        {(table?.metrics?.length ?? 0) > 0 && (
          <div className="px-3.5 pb-4">
            <SavedMetricsList metrics={table!.metrics} />
          </div>
        )}
      </OverlayScrollArea>
    </div>
  );
}
