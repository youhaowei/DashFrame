import {
  fetchStandaloneTable,
  parseAllowedHosts,
} from "@dashframe/connector-rest/src/standalone";
import { z } from "zod";

export function standaloneEmbed(env: NodeJS.ProcessEnv) {
  const hosts = parseAllowedHosts(env.DASHFRAME_REST_ALLOWED_HOSTS);
  const bindings = z
    .record(z.uuid(), z.record(z.uuid(), z.url({ protocol: /^https?$/ })))
    .parse(JSON.parse(env.DASHFRAME_EMBED_REST || "{}"));
  const tables = new Map<string, string>();
  for (const dashboard of Object.values(bindings)) {
    for (const [id, endpoint] of Object.entries(dashboard)) {
      if (tables.has(id) && tables.get(id) !== endpoint)
        throw new Error("Conflicting REST bindings for one table");
      tables.set(id, endpoint);
    }
  }
  return {
    tableIds: (dashboardId: string) =>
      Object.keys(
        Object.hasOwn(bindings, dashboardId) ? bindings[dashboardId]! : {},
      ),
    fetchTable: (id: string, signal?: AbortSignal) => {
      const endpoint = tables.get(id);
      return endpoint
        ? fetchStandaloneTable(endpoint, id, hosts, signal)
        : undefined;
    },
  };
}
