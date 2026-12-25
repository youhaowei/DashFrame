import type { CreateDataSourceInput, UUID } from "@dashframe/types";

export type SupportedRemoteConnectorId =
  | "bigquery"
  | "notion"
  | "postgres"
  | "rest"
  | "googleAnalytics";

export interface RemoteResource {
  id: string;
  title: string;
  /** What it holds, when the title alone may not say. */
  description?: string;
}

interface ConnectRemoteSourceOptions {
  connectorId: Exclude<SupportedRemoteConnectorId, "googleAnalytics">;
  connectorName: string;
  credentials: Record<string, unknown>;
  addSource: (input: CreateDataSourceInput) => Promise<UUID>;
  removeSource: (id: UUID) => Promise<void>;
  /** Lists what the new source offers, which also proves it connects. */
  listResources: (id: UUID) => Promise<RemoteResource[]>;
}

/** The source may still exist because its compensating delete failed. */
export class RemoteSourceCleanupError extends AggregateError {
  readonly sourceId: UUID;

  constructor(sourceId: UUID, cause: unknown, cleanupCause: unknown) {
    super(
      [cause, cleanupCause],
      "Failed to connect and clean up the data source",
    );
    this.name = "RemoteSourceCleanupError";
    this.sourceId = sourceId;
  }
}

/** Create, probe, and compensate a remote source as one onboarding operation. */
export async function connectRemoteSource({
  connectorId,
  connectorName,
  credentials,
  addSource,
  removeSource,
  listResources,
}: ConnectRemoteSourceOptions): Promise<{
  connectorId: SupportedRemoteConnectorId;
  sourceId: UUID;
  resources: RemoteResource[];
}> {
  const apiKey =
    typeof credentials.apiKey === "string" ? credentials.apiKey : undefined;
  const connectionString =
    typeof credentials.connectionString === "string"
      ? credentials.connectionString
      : undefined;
  // Everything the form asks for besides the credential is a plain setting.
  const settings = Object.fromEntries(
    Object.entries(credentials).flatMap(([key, value]) =>
      key !== "apiKey" &&
      key !== "connectionString" &&
      typeof value === "string" &&
      value.trim()
        ? [[key, value.trim()]]
        : [],
    ),
  );

  let sourceId: UUID | null = null;
  try {
    sourceId = await addSource({
      type: connectorId,
      name: connectorName,
      apiKey,
      connectionString,
      config: Object.keys(settings).length ? settings : undefined,
    });
    const resources = await listResources(sourceId);
    return { connectorId, sourceId, resources };
  } catch (cause) {
    if (sourceId) {
      try {
        await removeSource(sourceId);
      } catch (cleanupCause) {
        throw new RemoteSourceCleanupError(sourceId, cause, cleanupCause);
      }
    }
    throw cause;
  }
}
