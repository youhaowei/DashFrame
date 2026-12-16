import { listAllArtifacts } from "@/data/artifact-lists";
import { requestHost } from "@/data/host";
import type {
  DataFrameAnalysis,
  DataFrameJSON,
  Field,
  Metric,
  SourceSchema,
  UUID,
} from "@dashframe/types";
import {
  LOCAL_ARROW_LIMIT_MB,
  localArrowSizeIsAllowed,
} from "@dashframe/types";

import { api } from "@dashframe/convex-backend/api";
import { getConvexClient } from "@/data/runtime";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 32_768;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, offset + chunkSize),
    );
  }
  return btoa(binary);
}

/** Connector-specific onboarding for local file bytes. */
export async function ingestLocalDataFrame(
  dataTableId: UUID,
  arrowBuffer: Uint8Array,
  primaryKey?: string | string[],
  replacement?: {
    expectedDataFrameId: UUID | null;
    name: string;
    table: string;
    sourceSchema: SourceSchema;
    fields: Field[];
    metrics: Metric[];
  },
): Promise<{ dataFrameId: UUID; rowCount: number; columnCount: number }> {
  if (!localArrowSizeIsAllowed(arrowBuffer.byteLength)) {
    throw new Error(
      `This file is too large to store once imported (limit ${LOCAL_ARROW_LIMIT_MB}MB).`,
    );
  }
  return requestHost("ingestLocalDataFrame", {
    operationId: crypto.randomUUID(),
    dataTableId,
    arrowBase64: bytesToBase64(arrowBuffer),
    primaryKey,
    ...(replacement ? { replacement } : {}),
  });
}

export type DataFrameEntry = DataFrameJSON & {
  name: string;
  insightId?: UUID;
  sourceId?: UUID;
  definitionId?: UUID;
  rowCount?: number;
  columnCount?: number;
  analysis?: DataFrameAnalysis | null;
  lastRefreshedAt?: number;
  currentInsightResult?: boolean;
};

export type DataFramePage =
  | {
      status: "ready";
      schema: readonly { id: UUID; name: string; type: string }[];
      rows: Record<string, unknown>[];
      totalCount: number;
      page: { offset: number; limit: number; returned: number };
    }
  | { status: "failed"; code: string; message: string };

/** Read a bounded page from a server-owned DataFrame handle. */
export async function queryDataFrame(
  dataFrameId: UUID,
  options: {
    offset?: number;
    limit?: number;
    sort?: Array<{ fieldId: UUID; direction: "asc" | "desc" }>;
  } = {},
): Promise<DataFramePage> {
  return (await requestHost("queryDataFrame", {
    dataFrameId,
    ...options,
  })) as DataFramePage;
}

export async function removeDataFrame(id: UUID): Promise<void> {
  await requestHost("removeDataFrameEntry", { id });
}

/** Resolves false when the table was cleared or refreshed in the meantime. */
export async function clearTableCachedData(
  tableId: UUID,
  expectedDataFrameId: UUID,
): Promise<boolean> {
  const { cleared } = await requestHost("clearTableCachedData", {
    tableId,
    expectedDataFrameId,
  });
  return cleared;
}

export async function clearAllData(): Promise<void> {
  await requestHost("clearAllData", {});
}

export async function getDataFrameEntry(
  id: UUID,
): Promise<DataFrameEntry | undefined> {
  const result = await getConvexClient().query(api.app.getDataFrameEntry, {
    id,
  });
  return (result as DataFrameEntry | null) ?? undefined;
}

export async function getAllDataFrames(): Promise<DataFrameEntry[]> {
  const result = await listAllArtifacts(
    getConvexClient(),
    api.app.listDataFrames,
    {},
  );
  return result as DataFrameEntry[];
}
