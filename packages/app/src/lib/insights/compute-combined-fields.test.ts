import { fieldIdToColumnAlias, metricIdToColumnAlias } from "@dashframe/engine";
import type {
  DataTable,
  Insight,
  InsightJoinConfig,
  UUID,
} from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";
import {
  computeCombinedFields,
  computeFilterableFields,
  resolveInsightAuthoringTable,
  resolveInsightAvailableFields,
  type CombinedField,
} from "./compute-combined-fields";

/**
 * Locks the filterable-field narrowing used by the FilterEditDialog picker.
 * Every offered field must back a working, unambiguous predicate — so dropped
 * right join-keys and ambiguous duplicate column names are excluded. Mirrors
 * the insight SQL builder's join emission (right join-key dropped) and its
 * column-name-based filter resolution.
 */

function makeTable(id: string, name: string, fieldNames: string[]): DataTable {
  return {
    id,
    name,
    fields: fieldNames.map((n) => ({
      id: `${id}-${n}`,
      name: n,
      type: "string" as const,
    })),
  } as unknown as DataTable;
}

function innerJoin(
  rightTableId: string,
  leftKey: string,
  rightKey = "id",
): InsightJoinConfig {
  return { type: "inner", rightTableId, leftKey, rightKey };
}

describe("computeCombinedFields", () => {
  it("disambiguates a 2-way joined-vs-joined column collision (base lacks the name)", () => {
    // Regression: old code only checked base-vs-joined collisions. If two
    // joined tables share a column name absent from the base, both fields
    // stayed unprefixed → duplicate displayNames in the combined output.
    const base = makeTable("t-base", "users", ["name"]);
    const joinA = makeTable("t-a", "accounts", ["id", "email"]);
    const joinB = makeTable("t-b", "bookings", ["id", "date"]);

    const joins: InsightJoinConfig[] = [
      innerJoin("t-a", "account_id"),
      innerJoin("t-b", "booking_id"),
    ];

    const { fields } = computeCombinedFields(base, joins, [base, joinA, joinB]);
    const displayNames = fields.map((f) => f.displayName);

    // All display names must be unique — no two fields may share one.
    const unique = new Set(displayNames);
    expect(unique.size).toBe(displayNames.length);

    // Both joined `id` fields must be prefixed (they collide with each other).
    const idFields = fields.filter((f) => f.name === "id");
    expect(idFields).toHaveLength(2);
    for (const f of idFields) {
      expect(f.displayName).toContain(".");
    }
    expect(idFields[0].displayName).not.toBe(idFields[1].displayName);
  });

  it("widens the suffix when colliding fields also share a field-id prefix", () => {
    // Pathological double-collision: three joined tables all shorten to the
    // same display prefix ("data"), so all three `id` fields compute "data.id".
    // Two of them ALSO share the first 4 chars of their field id ("shar"), so
    // the short 4-char suffix would still collide. The post-prefix guard must
    // widen the suffix until every name is unique.
    const u1 = "11111111-1111-4111-1111-111111111111";
    const u2 = "22222222-2222-4222-2222-222222222222";
    const u3 = "33333333-3333-4333-3333-333333333333";
    // Field ids are `${tableId}-id`. joinB and joinC share the "shar" prefix.
    const base = makeTable("t-base", "events", ["name"]);
    const joinA = makeTable("t-a", `data_${u1}`, ["id", "label"]);
    const joinB = makeTable("shared-bbbb", `data_${u2}`, ["id", "value"]);
    const joinC = makeTable("shared-cccc", `data_${u3}`, ["id", "note"]);

    const joins: InsightJoinConfig[] = [
      innerJoin("t-a", "a_id"),
      innerJoin("shared-bbbb", "b_id"),
      innerJoin("shared-cccc", "c_id"),
    ];

    const { fields } = computeCombinedFields(base, joins, [
      base,
      joinA,
      joinB,
      joinC,
    ]);
    const displayNames = fields.map((f) => f.displayName);
    // Every display name unique — including the two sharing the "shar" id prefix.
    expect(new Set(displayNames).size).toBe(displayNames.length);

    const idFields = fields.filter((f) => f.name === "id");
    expect(idFields).toHaveLength(3);
    expect(new Set(idFields.map((f) => f.displayName)).size).toBe(3);
  });
});

describe("resolveInsightAuthoringTable", () => {
  it("resolves joined fields from an unmaterialized upstream source", () => {
    const orders = makeTable("orders", "Orders", ["account_id"]);
    const accounts = makeTable("accounts", "Accounts", ["id", "name"]);
    const upstream = {
      id: "upstream",
      name: "Upstream",
      source: { sourceType: "dataTable", sourceId: orders.id },
      selectedFields: [],
      metrics: [],
      joins: [innerJoin(accounts.id, "account_id")],
      createdAt: 0,
    } as Insight;
    const derived = {
      id: "derived",
      name: "Derived",
      source: { sourceType: "insight", sourceId: upstream.id },
      selectedFields: [],
      metrics: [],
      createdAt: 0,
    } as Insight;

    const source = resolveInsightAuthoringTable(
      derived,
      [orders, accounts],
      [upstream, derived],
    );

    expect(source?.fields.map((field) => field.id)).toEqual([
      "orders-account_id",
      "accounts-name",
    ]);
  });

  it("exposes only the immediate upstream Insight result schema", () => {
    const tableId = crypto.randomUUID() as UUID;
    const outputFieldId = crypto.randomUUID() as UUID;
    const rootOnlyFieldId = crypto.randomUUID() as UUID;
    const upstreamId = crypto.randomUUID() as UUID;
    const derivedId = crypto.randomUUID() as UUID;
    const metricId = crypto.randomUUID() as UUID;
    const minMetricId = crypto.randomUUID() as UUID;
    const table = {
      ...makeTable(tableId, "orders", []),
      dataFrameId: crypto.randomUUID() as UUID,
      fields: [
        {
          id: outputFieldId,
          name: "Country",
          tableId,
          columnName: "country",
          type: "string" as const,
        },
        {
          id: rootOnlyFieldId,
          name: "Revenue",
          tableId,
          columnName: "revenue",
          type: "number" as const,
        },
      ],
    } as DataTable;
    const upstream = {
      id: upstreamId,
      name: "Countries",
      source: { sourceType: "dataTable", sourceId: tableId },
      selectedFields: [outputFieldId],
      metrics: [
        {
          id: metricId,
          name: "Count",
          sourceTable: tableId,
          aggregation: "count",
        },
        {
          id: minMetricId,
          name: "First country",
          sourceTable: tableId,
          columnName: "country",
          aggregation: "min",
        },
      ],
      createdAt: 0,
    } as Insight;
    const derived = {
      id: derivedId,
      name: "Derived",
      source: { sourceType: "insight", sourceId: upstreamId },
      selectedFields: [],
      metrics: [],
      createdAt: 0,
    } as Insight;

    const source = resolveInsightAuthoringTable(
      derived,
      [table],
      [upstream, derived],
    );

    expect(source?.id).toBe(upstreamId);
    expect(source?.fields).toEqual([
      expect.objectContaining({
        id: outputFieldId,
        columnName: fieldIdToColumnAlias(outputFieldId),
      }),
      expect.objectContaining({
        id: metricId,
        columnName: metricIdToColumnAlias(metricId),
      }),
      expect.objectContaining({
        id: minMetricId,
        columnName: metricIdToColumnAlias(minMetricId),
        type: "string",
      }),
    ]);
    expect(source?.fields.some((field) => field.id === rootOnlyFieldId)).toBe(
      false,
    );
  });
});

describe("resolveInsightAvailableFields", () => {
  it("combines a composed source output with the derived Insight's joins", () => {
    const orders = makeTable("orders", "Orders", ["country", "account_id"]);
    const accounts = makeTable("accounts", "Accounts", ["id", "segment"]);
    const upstream = {
      id: "upstream",
      name: "Upstream",
      source: { sourceType: "dataTable", sourceId: orders.id },
      selectedFields: ["orders-country", "orders-account_id"],
      metrics: [],
      createdAt: 0,
    } as Insight;
    const derived = {
      id: "derived",
      name: "Derived",
      source: { sourceType: "insight", sourceId: upstream.id },
      selectedFields: [],
      metrics: [],
      joins: [
        innerJoin(accounts.id, fieldIdToColumnAlias("orders-account_id")),
      ],
      createdAt: 0,
    } as Insight;

    expect(
      resolveInsightAvailableFields(
        derived,
        [orders, accounts],
        [upstream, derived],
      ).map((field) => field.id),
    ).toEqual(["orders-country", "orders-account_id", "accounts-segment"]);
  });
});

function field(overrides: Partial<CombinedField>): CombinedField {
  return {
    id: overrides.id ?? `id-${overrides.name ?? "f"}`,
    name: overrides.name ?? "f",
    type: "string",
    columnName: overrides.columnName,
    sourceTableId: overrides.sourceTableId ?? "table-base",
    displayName: overrides.displayName ?? overrides.name ?? "f",
    ...overrides,
  } as CombinedField;
}

describe("computeFilterableFields", () => {
  it("excludes the right-side join key (dropped from the emitted subquery)", () => {
    // The joined table's `room_id` is joined on join.rightKey and dropped from
    // the subquery — a filter on it would silently resolve to a missing column.
    const fields = [
      field({ id: "lead-id", name: "lead_id", columnName: "lead_id" }),
      field({
        id: "room-id",
        name: "room_id",
        columnName: "room_id",
        sourceTableId: "table-rooms",
      }),
      field({
        id: "room-name",
        name: "room_name",
        columnName: "room_name",
        sourceTableId: "table-rooms",
      }),
    ];
    const joins: InsightJoinConfig[] = [
      innerJoin("table-rooms", "lead_id", "room_id"),
    ];
    const result = computeFilterableFields(fields, joins);
    expect(result.map((f) => f.columnName)).toEqual(["lead_id", "room_name"]);
    expect(result.some((f) => f.columnName === "room_id")).toBe(false);
  });

  it("excludes both sides of an ambiguous duplicate column name", () => {
    // Base `id` and joined `id` both persist the bare value "id"; the resolver
    // cannot disambiguate, so neither may be offered.
    const fields = [
      field({ id: "base-id", name: "id", columnName: "id" }),
      field({
        id: "join-id",
        name: "id",
        columnName: "id",
        sourceTableId: "t2",
        displayName: "rooms.id",
      }),
      field({ id: "amount", name: "amount", columnName: "amount" }),
    ];
    // No join key dropping in play here (rightKey unrelated).
    const joins: InsightJoinConfig[] = [
      innerJoin("t2", "amount", "amount_ref"),
    ];
    const result = computeFilterableFields(fields, joins);
    expect(result.map((f) => f.columnName)).toEqual(["amount"]);
  });

  it("keeps a base column whose name matches a dropped joined join-key", () => {
    // Base `id` and joined `id` share a name, and the join's rightKey IS `id`.
    // The JOINED `id` is the dropped right join-key and must be excluded — but
    // the BASE `id` stays in the emitted query, is unambiguous once the joined
    // key is gone, and MUST remain filterable. (Regression: an earlier version
    // dropped every field whose name matched any rightKey, hiding the base id.)
    const fields = [
      field({ id: "base-id", name: "id", columnName: "id" }), // base table
      field({
        id: "join-id",
        name: "id",
        columnName: "id",
        sourceTableId: "t2", // joined table — this is the right join-key
        displayName: "rooms.id",
      }),
      field({ id: "amount", name: "amount", columnName: "amount" }),
    ];
    const joins: InsightJoinConfig[] = [innerJoin("t2", "id")];
    const result = computeFilterableFields(fields, joins);
    // Base `id` survives (and is the only `id` left, so unambiguous); the
    // joined `id` is dropped as the right join-key.
    expect(result.map((f) => f.id).sort()).toEqual(["amount", "base-id"]);
    const ids = result.filter((f) => f.columnName === "id");
    expect(ids).toHaveLength(1);
    expect(ids[0].id).toBe("base-id");
  });
});
