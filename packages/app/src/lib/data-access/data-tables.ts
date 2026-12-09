import {
  cmd,
  type DataTable,
  type Field,
  type Metric,
  type SourceSchema,
  type UUID,
} from "@dashframe/types";

import { api } from "@dashframe/convex-backend/api";
import { getConvexClient } from "@/data/runtime";

/** Build the explicit default Count metric for a newly minted DataTable. */
export function makeDefaultCountMetric(tableId: UUID): Metric {
  return {
    id: crypto.randomUUID() as UUID,
    name: "Count",
    tableId,
    columnName: undefined,
    aggregation: "count",
  };
}

/**
 * Create a DataTable via the `CreateDataTable` command vocabulary — the
 * PRIMITIVE that does NOT auto-inject metrics. Callers are responsible for
 * passing explicit metrics (e.g. the default Count metric for file ingests).
 *
 * The command path stores exactly the supplied metrics, keeping default metric
 * policy explicit at each ingestion caller.
 */
export async function createDataTable(args: {
  id: UUID;
  dataSourceId: UUID;
  name: string;
  table: string;
  sourceSchema?: SourceSchema;
  fields?: Field[];
  metrics?: Metric[];
  dataFrameId?: UUID;
}): Promise<UUID> {
  await getConvexClient().mutation(api.app.commitBatch, {
    commands: [cmd("CreateDataTable", args)],
  });
  return args.id;
}

/**
 * Removes a table this client just created, when nothing uses it and no data
 * has landed in it. For undoing a creation whose follow-up (such as the data
 * upload) failed. Both are judged when the delete commits, so an upload that
 * lands first keeps the table and its data.
 */
export async function deleteEmptyDataTable(id: UUID): Promise<void> {
  await getConvexClient().mutation(api.app.commitBatch, {
    commands: [cmd("DeleteNode", { id, ifUnused: true, ifEmpty: true })],
  });
}

export async function getDataTable(id: UUID): Promise<DataTable | undefined> {
  const result = await getConvexClient().query(api.app.getDataTable, { id });
  return (result as DataTable | null) ?? undefined;
}
