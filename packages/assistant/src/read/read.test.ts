/**
 * Read-layer contracts — the privacy-aware graph resolver.
 *
 * These tests pin the LOAD-BEARING contracts of the read layer against an
 * in-memory fake GraphReader (a hand-built artifact graph). The fake stands in
 * for the host's draft-scoped server seam; the apps/server integration test
 * proves the SAME resolver against a real PGlite app + real draft overlay +
 * real Field.sensitivity. Here we prove the resolver logic and the floor in
 * isolation, where cause→effect is obvious.
 *
 * Contracts under test:
 *   - readNeighborhood = invocation point + 1 hop, NOT the whole graph.
 *   - readGraph / find navigate BEYOND one hop.
 *   - readArtifact returns structure (the definition), ungated.
 *   - readData always emits profiles; optional samples keep cleared columns raw
 *     and obfuscate restricted columns; structure is never gated.
 */

import type {
  DataSource,
  DataTable,
  Field,
  Insight,
  Visualization,
} from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";

import { applyFloor } from "./floor.js";
import { neighbors, search } from "./graph.js";
import { assembleDataRead } from "./perception.js";
import type {
  DashboardRead,
  DataFrameRead,
  DataReadResult,
  GraphReader,
  NodeRef,
} from "./port.js";
import { createReadTools } from "./tools.js";

// ---------------------------------------------------------------------------
// A small fixed graph:
//
//   source(src1) ─owns→ table(tblOrders) ─reads→ insight(insRevenue) ─renders→ viz(vizBar) ─placed→ dashboard(dashMain)
//
// tblOrders has a sensitive `email` column and a cleared `amount` column.
// A SECOND, fully-cleared table (tblPublic) feeds insight insPublic — used to
// prove an unmasked read.
// ---------------------------------------------------------------------------

const FIELD_EMAIL: Field = {
  id: "f-email",
  name: "email",
  tableId: "tblOrders",
  type: "string",
  sensitivity: "sensitive",
};
const FIELD_AMOUNT: Field = {
  id: "f-amount",
  name: "amount",
  tableId: "tblOrders",
  type: "number",
  sensitivity: "cleared",
};
const FIELD_REGION: Field = {
  id: "f-region",
  name: "region",
  tableId: "tblPublic",
  type: "string",
  sensitivity: "cleared",
};

const SRC: DataSource = {
  id: "src1",
  type: "rest",
  name: "Orders API",
  config: {} as DataSource["config"],
  createdAt: 0,
};
const TBL_ORDERS: DataTable = {
  id: "tblOrders",
  dataSourceId: "src1",
  name: "Orders",
  table: "orders",
  fields: [FIELD_EMAIL, FIELD_AMOUNT],
  metrics: [],
  createdAt: 0,
};
const TBL_PUBLIC: DataTable = {
  id: "tblPublic",
  dataSourceId: "src1",
  name: "Regions",
  table: "regions",
  fields: [FIELD_REGION],
  metrics: [],
  createdAt: 0,
};
const INS_REVENUE: Insight = {
  id: "insRevenue",
  name: "Revenue by email",
  source: { sourceType: "dataTable", sourceId: "tblOrders" },
  selectedFields: ["f-email", "f-amount"],
  metrics: [],
  createdAt: 0,
};
const INS_PUBLIC: Insight = {
  id: "insPublic",
  name: "Regions list",
  source: { sourceType: "dataTable", sourceId: "tblPublic" },
  selectedFields: ["f-region"],
  metrics: [],
  createdAt: 0,
};
// Insight-on-insight composition carries an explicitly discriminated source.
const INS_COMPOSED: Insight = {
  id: "insComposed",
  name: "Composed over revenue",
  source: { sourceType: "insight", sourceId: "insRevenue" },
  selectedFields: [],
  metrics: [],
  createdAt: 0,
};
const INS_UNRESOLVED: Insight = {
  id: "insUnresolved",
  name: "Broken field reference",
  source: { sourceType: "dataTable", sourceId: "tblPublic" },
  selectedFields: ["f-missing"],
  metrics: [],
  createdAt: 0,
};
const VIZ_BAR: Visualization = {
  id: "vizBar",
  insightId: "insRevenue",
  name: "Revenue bar",
  visualizationType: "barY",
  spec: {} as Visualization["spec"],
  createdAt: 0,
};
const DASH_MAIN: DashboardRead = {
  id: "dashMain",
  name: "Main dashboard",
  items: [{ id: "item1", type: "visualization", visualizationId: "vizBar" }],
};

const DATAFRAME: DataFrameRead = {
  id: "df1",
  name: "Revenue result",
  insightId: "insRevenue",
  fieldIds: ["f-email", "f-amount"],
};

/** A fake reader over the fixed graph. `readDataProfile` mirrors the host: it
 * resolves the artifact's source fields and runs them through `applyFloor`. */
function makeReader(): GraphReader {
  const tables = [TBL_ORDERS, TBL_PUBLIC];
  const insights = [INS_REVENUE, INS_PUBLIC, INS_COMPOSED, INS_UNRESOLVED];
  const vizzes = [VIZ_BAR];
  const dashboards = [DASH_MAIN];

  const sourceFieldsFor = (
    node: NodeRef,
  ): { fields: Field[]; missing: boolean; unresolved: boolean } => {
    if (node.kind === "dataTable") {
      const table = tables.find((t) => t.id === node.id);
      return {
        fields: table?.fields ?? [],
        missing: table === undefined,
        unresolved: false,
      };
    }
    const ins = insights.find((i) => i.id === node.id);
    if (!ins) return { fields: [], missing: true, unresolved: false };
    const tbl =
      ins.source.sourceType === "dataTable"
        ? tables.find((t) => t.id === ins.source.sourceId)
        : undefined;
    const byId = new Map((tbl?.fields ?? []).map((f) => [f.id, f]));
    const fields = (ins.selectedFields ?? [])
      .map((id) => byId.get(id))
      .filter((f): f is Field => f !== undefined);
    return {
      fields,
      missing: false,
      unresolved: (ins.selectedFields ?? []).length > fields.length,
    };
  };

  return {
    getDataSource: async (id) => (id === "src1" ? SRC : null),
    getDataTable: async (id) => tables.find((t) => t.id === id) ?? null,
    getDataFrameEntry: async (id) => (id === "df1" ? DATAFRAME : null),
    getInsight: async (id) => insights.find((i) => i.id === id) ?? null,
    getVisualization: async (id) => vizzes.find((v) => v.id === id) ?? null,
    getDashboard: async (id) => dashboards.find((d) => d.id === id) ?? null,
    listDataSources: async () => [SRC],
    listDataTables: async (dataSourceId) =>
      dataSourceId
        ? tables.filter((t) => t.dataSourceId === dataSourceId)
        : tables,
    listDataFrames: async () => [DATAFRAME],
    listInsights: async () => insights,
    listVisualizations: async (insightId) =>
      insightId ? vizzes.filter((v) => v.insightId === insightId) : vizzes,
    listDashboards: async () => dashboards,
    getDataFrameByInsight: async (insightId) =>
      insightId === "insRevenue" ? DATAFRAME : null,
    readDataProfile: async (node) => {
      const source = sourceFieldsFor(node);
      if (source.missing) return null;
      const result = applyFloor(
        node,
        source.fields.map((f) => ({
          name: f.name,
          type: f.type,
          sensitivity: f.sensitivity,
        })),
        { forceMask: source.unresolved },
      );
      return source.unresolved
        ? {
            ...result,
            resolution: "unresolved",
            unresolvedReason: "one or more selected fields could not resolve",
          }
        : { ...result, resolution: "complete" };
    },
    readSource: async (file) =>
      file === "apps/server/src/functions/commands.ts"
        ? "// source text"
        : null,
  };
}

// ---------------------------------------------------------------------------
// Neighborhood = invocation point + 1 hop (NOT the whole graph)
// ---------------------------------------------------------------------------

describe("readNeighborhood — ambient = invocation + 1 hop", () => {
  it("returns only direct neighbors of the insight, both directions", async () => {
    const reader = makeReader();
    const hood = await neighbors(reader, { kind: "insight", id: "insRevenue" });
    expect(hood).not.toBeNull();
    expect(hood!.center.name).toBe("Revenue by email");

    // downstream: base table + result dataframe (1 hop down).
    const down = hood!.downstream.map((n) => n.ref.id).sort();
    expect(down).toEqual(["df1", "tblOrders"]);
    // upstream (1 hop up): the viz that renders it + the insight composed ON it
    // (insComposed's base is insRevenue — the reverse insight-on-insight edge).
    expect(hood!.upstream.map((n) => n.ref.id).sort()).toEqual([
      "insComposed",
      "vizBar",
    ]);

    // NOT the whole graph: the dashboard (2 hops up) is absent from neighbors.
    const allIds = [...down, ...hood!.upstream.map((n) => n.ref.id)];
    expect(allIds).not.toContain("dashMain");
    expect(allIds).not.toContain("src1");
  });
});

// ---------------------------------------------------------------------------
// readGraph / find navigate BEYOND one hop
// ---------------------------------------------------------------------------

describe("readGraph / find — global reach beyond one hop", () => {
  it("find by name substring matches across kinds", async () => {
    const reader = makeReader();
    const hits = await search(reader, { name: "revenue" });
    const ids = hits.map((h) => h.ref.id).sort();
    // "Revenue by email" (insight), "Composed over revenue" (insight),
    // "Revenue result" (dataFrame — now searchable), "Revenue bar" (viz).
    expect(ids).toEqual(["df1", "insComposed", "insRevenue", "vizBar"]);
  });
});

describe("readData — tiered data, floor-gated", () => {
  it("degrades to profiles-only when readDataSample fails", async () => {
    const reader: GraphReader = {
      ...makeReader(),
      readDataSample: async () => {
        throw new Error("query timeout");
      },
    };
    const { readData } = createReadTools(reader);
    const res = await readData.execute("c", {
      kind: "dataTable",
      id: "tblPublic",
    });
    const data = res.details as DataReadResult;
    expect(data.masked).toBe(false);
    expect(data.columns.map((c) => c.name)).toEqual(["region"]);
    expect(data.sample).toBeUndefined();
    expect((res.content[0] as { text?: string } | undefined)?.text).toContain(
      "No raw rows (profiles-only floor)",
    );
  });

  it("keeps cleared sample columns raw while obfuscating restricted columns", async () => {
    const reader: GraphReader = {
      ...makeReader(),
      readDataSample: async () => [{ email: "alice@example.com", amount: 42 }],
    };
    const { readData } = createReadTools(reader);
    const res = await readData.execute("c", {
      kind: "dataTable",
      id: "tblOrders",
    });
    const data = res.details as DataReadResult;
    expect(data.masked).toBe(true);
    expect(data.sample).toEqual({
      tier: "mixed",
      rows: [{ email: "<text>", amount: 42 }],
      rowCount: 1,
      truncated: false,
    });
  });

  it("reports an empty sample when the sampler returns no rows and no profile sample exists", async () => {
    const reader: GraphReader = {
      ...makeReader(),
      readDataSample: async () => [],
    };
    const { readData } = createReadTools(reader);
    const res = await readData.execute("c", {
      kind: "dataTable",
      id: "tblPublic",
    });
    expect((res.details as DataReadResult).sample).toEqual({
      tier: "raw",
      rows: [],
      rowCount: 0,
      truncated: false,
    });
  });

  it("does not throw when budgeting samples with bigint values", () => {
    const data = assembleDataRead(
      { kind: "dataTable", id: "tblCounts" },
      false,
      [{ name: "count", type: "bigint", sensitivity: "cleared" }],
      {
        sampleRows: [{ count: 42n }, { count: 99n }],
        maxRows: 2,
      },
    );
    expect(data.sample?.tier).toBe("raw");
    expect(data.sample?.rows).toEqual([{ count: 42n }, { count: 99n }]);
  });

  it("fully obfuscates samples when lineage resolution is unresolved", async () => {
    const node = { kind: "insight" as const, id: "insPartiallyResolved" };
    const reader: GraphReader = {
      ...makeReader(),
      readDataProfile: async () => ({
        node,
        masked: true,
        resolution: "unresolved",
        unresolvedReason: "lineage incomplete",
        columns: [
          { name: "email", type: "string", sensitivity: "sensitive" },
          { name: "amount", type: "number", sensitivity: "cleared" },
        ],
      }),
      readDataSample: async () => [{ email: "a@example.com", amount: 42 }],
    };
    const { readData } = createReadTools(reader);
    const res = await readData.execute("c", node);

    const data = res.details as DataReadResult;
    expect(data.sample).toEqual({
      tier: "obfuscated",
      rows: [{ email: "<text>", amount: 0 }],
      rowCount: 1,
      truncated: false,
    });
  });
});
