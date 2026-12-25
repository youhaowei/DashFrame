import { requestHost } from "@/data/host";
import {
  deterministicDataSourceId,
  type DataSource,
  type UUID,
} from "@dashframe/types";

import { api } from "@dashframe/convex-backend/api";
import { getConvexClient } from "@/data/runtime";

export async function getDataSource(id: UUID): Promise<DataSource | undefined> {
  const result = await getConvexClient().query(api.app.getDataSource, { id });
  return (result as DataSource | null) ?? undefined;
}

export async function getOrCreateDataSourceByType(
  type: string,
  name: string,
): Promise<DataSource> {
  const id = await deterministicDataSourceId(type);
  // The host commits against this deterministic ID, so concurrent imports share one source.
  await requestHost("getOrCreateDataSource", {
    id,
    type,
    name,
  });
  // The command returns only `{ id }`; read back the full row so callers keep
  // the DataSource contract they had with the old coarse mutation.
  const source = await getDataSource(id);
  if (!source) throw new Error(`Data source ${id} missing after get-or-create`);
  return source;
}
