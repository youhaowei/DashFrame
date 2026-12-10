import type { DataTable, Field, Insight, UUID } from "@dashframe/types";
import { fieldIdToColumnAlias } from "@dashframe/engine";
import { describe, expect, it } from "vite-plus/test";
import { validateJoinSearch } from "@/routes/dashboards/$dashboardId_.join.$insightId.$tableId";
import { joinTableConfigurationLink } from "@/components/visualizations/join-navigation";
import {
  buildJoinPreviewColumnConfigs,
  buildJoinSourceColumnConfigs,
  resolveActiveJoinField,
} from "./join-preview-columns";

import {
  buildJoinPreviewInsight,
  isJoinPreviewComputing,
  joinReturnLink,
  resolveJoinImmediateSourceInsight,
  resolveJoinLeftFields,
  resolveJoinLeftPreviewFields,
} from "./JoinConfigureContent";

const baseTableId = "10000000-0000-4000-8000-000000000001" as UUID;
const joinTableId = "10000000-0000-4000-8000-000000000002" as UUID;
const leftField = {
  id: "10000000-0000-4000-8000-000000000003",
  tableId: baseTableId,
  name: "Account ID",
  columnName: "account_id",
  type: "string",
} as Field;
const rightField = {
  id: "10000000-0000-4000-8000-000000000004",
  tableId: joinTableId,
  name: "ID",
  columnName: "id",
  type: "string",
} as Field;
const insight = {
  id: "10000000-0000-4000-8000-000000000005",
  name: "Accounts",
  source: { sourceType: "dataTable", sourceId: baseTableId },
  selectedFields: [leftField.id],
  metrics: [],
  filters: [
    {
      field: leftField.id,
      operator: "eq",
      value: "active",
    },
  ],
  sorts: [{ field: leftField.id, direction: "asc" }],
  joins: [],
  createdAt: 0,
} as Insight;
const joinTable = {
  id: joinTableId,
  name: "Owners",
  fields: [rightField],
} as DataTable;

describe("join report context", () => {
  it("round trips the report's chart tab through table join configuration", () => {
    const joinLink = joinTableConfigurationLink(
      "report-b",
      insight.id,
      joinTable.id,
      "chart-c",
    );
    const search = validateJoinSearch(joinLink.search);

    expect(joinLink).toEqual({
      to: `/dashboards/report-b/join/${insight.id}/${joinTable.id}`,
      search: { chart: "chart-c" },
    });
    expect(joinReturnLink("report-b", search.chart)).toEqual({
      to: "/dashboards/report-b",
      search: { chart: "chart-c" },
    });
  });

  it("returns to the report itself without a chart", () => {
    expect(validateJoinSearch({ chart: "  " })).toEqual({ chart: undefined });
    expect(validateJoinSearch({ chart: ["chart-c"] })).toEqual({
      chart: undefined,
    });
    expect(joinReturnLink("report-b")).toEqual({
      to: "/dashboards/report-b",
      search: {},
    });
  });
});

describe("join preview definition", () => {
  it("uses a typed ephemeral Insight and maps outer to the persisted full join", () => {
    const preview = buildJoinPreviewInsight(
      insight,
      joinTable,
      leftField,
      rightField,
      "outer",
    );

    expect(preview).toMatchObject({
      source: { sourceType: "dataTable", sourceId: baseTableId },
      selectedFields: [],
      metrics: [],
      filters: [],
      sorts: [],
      joins: [
        {
          type: "full",
          rightTableId: joinTableId,
          leftKey: "account_id",
          rightKey: "id",
        },
      ],
    });
    expect(preview).not.toHaveProperty("sql");
    expect(preview).not.toHaveProperty("providerId");
    expect(preview).not.toHaveProperty("placement");
  });

  it("stops computing when the structured preview result fails", () => {
    expect(isJoinPreviewComputing(insight, false, null)).toBe(true);
    expect(isJoinPreviewComputing(insight, false, "Connector offline")).toBe(
      false,
    );
  });

  it("uses the immediate composed Insight output as join keys", () => {
    const upstream = { ...insight, id: "upstream" as UUID };
    const derived = {
      ...insight,
      id: "derived" as UUID,
      source: { sourceType: "insight", sourceId: upstream.id },
    } as Insight;
    const table = {
      id: baseTableId,
      name: "Accounts",
      fields: [leftField],
    } as DataTable;

    expect(
      resolveJoinLeftFields(derived, [table], [upstream, derived]),
    ).toEqual([
      expect.objectContaining({
        id: leftField.id,
        tableId: upstream.id,
        columnName: fieldIdToColumnAlias(leftField.id),
      }),
    ]);
    expect(
      resolveJoinImmediateSourceInsight(derived, [upstream, derived]),
    ).toBe(upstream);
  });
});

describe("join preview columns", () => {
  const field = (id: string, tableId: UUID, name: string, type: string) =>
    ({ id, tableId, name, columnName: name, type }) as Field;
  const basePlan = field(
    "20000000-0000-4000-8000-000000000001",
    baseTableId,
    "Plan",
    "string",
  );
  const churned = field(
    "20000000-0000-4000-8000-000000000002",
    baseTableId,
    "Churned",
    "number",
  );
  const joinPlan = field(
    "20000000-0000-4000-8000-000000000003",
    joinTableId,
    "Plan",
    "string",
  );
  const opened = field(
    "20000000-0000-4000-8000-000000000004",
    joinTableId,
    "OpenedDate",
    "date",
  );
  const epoch = Date.UTC(2026, 9, 5);

  it("labels source headers by field name, preserves upstream display names, and formats only date cells", () => {
    const configs = buildJoinSourceColumnConfigs(
      [{ ...opened, columnName: "opened_date" }, churned],
      [{ name: "opened_date", type: "date" }, { name: "Churned" }],
      opened.id,
      { opened_date: "OpenedDate (created_by)", Churned: "Churned" },
    );
    const byId = new Map(configs.map((config) => [config.id, config]));

    expect(byId.get("opened_date")).toMatchObject({
      label: "OpenedDate (created_by)",
      highlight: true,
    });
    expect(byId.get("opened_date")?.format?.(epoch)).toBe("Oct 5, 2026");
    expect(byId.get("opened_date")?.format?.(null)).toBe("—");
    expect(byId.get("Churned")?.format).toBeUndefined();
    expect(byId.get("Churned")).not.toHaveProperty("highlight");
  });

  it("keeps prior-join fields out of the Left Source preview header configs", () => {
    const rootStatus = {
      ...field(
        "20000000-0000-4000-8000-000000000010",
        baseTableId,
        "Ticket Status",
        "string",
      ),
      columnName: "status",
    };
    const priorStatus = {
      ...field(
        "20000000-0000-4000-8000-000000000011",
        joinTableId,
        "Account Status",
        "string",
      ),
      columnName: "status",
    };
    const rootTable = {
      id: baseTableId,
      name: "tickets",
      fields: [leftField, rootStatus],
    } as DataTable;
    const priorTable = {
      id: joinTableId,
      name: "accounts",
      fields: [rightField, priorStatus],
    } as DataTable;
    const joinedInsight = {
      ...insight,
      joins: [
        {
          type: "left",
          rightTableId: joinTableId,
          leftKey: "account_id",
          rightKey: "id",
        },
      ],
    } as Insight;

    const previewFields = resolveJoinLeftPreviewFields(
      joinedInsight,
      [rootTable, priorTable],
      [joinedInsight],
    );
    const configs = buildJoinSourceColumnConfigs(
      previewFields,
      [{ name: "status", type: "string" }],
      rootStatus.id,
    );
    const byId = new Map(configs.map((config) => [config.id, config]));

    expect(byId.get("status")).toMatchObject({
      label: "Ticket Status",
      highlight: true,
    });
  });

  it("qualifies duplicate result headers by table provenance and preserves repeat-join labels", () => {
    const alias = fieldIdToColumnAlias;
    const usersTableId = "10000000-0000-4000-8000-000000000009" as UUID;
    const ticketStatus = field(
      "20000000-0000-4000-8000-000000000020",
      baseTableId,
      "Status",
      "string",
    );
    const accountStatus = field(
      "20000000-0000-4000-8000-000000000021",
      joinTableId,
      "Status",
      "string",
    );
    const userStatus = field(
      "20000000-0000-4000-8000-000000000022",
      usersTableId,
      "Status",
      "string",
    );

    const multiHop = buildJoinPreviewColumnConfigs({
      columns: [
        { name: alias(ticketStatus.id), type: "string" },
        { name: alias(accountStatus.id), type: "string" },
        { name: alias(userStatus.id), type: "string" },
        { name: alias(churned.id), type: "number" },
      ],
      baseFields: [ticketStatus, accountStatus, churned],
      joinFields: [userStatus],
      displayNames: { [alias(churned.id)]: alias(churned.id) },
      leftSourceName: "tickets",
      joinTableName: "users",
      tableNamesById: new Map([
        [baseTableId, "tickets"],
        [joinTableId, "accounts"],
        [usersTableId, "users"],
      ]),
    });

    expect(
      multiHop.map(({ label, highlight }) => ({ label, highlight })),
    ).toEqual([
      { label: "Status (tickets)", highlight: "base" },
      { label: "Status (accounts)", highlight: "base" },
      { label: "Status (users)", highlight: "join" },
      { label: "Churned", highlight: "base" },
    ]);
    expect(multiHop[3]?.format).toBeUndefined();

    const repeatJoin = buildJoinPreviewColumnConfigs({
      columns: [
        { name: alias(basePlan.id), type: "string" },
        { name: alias(opened.id), type: "date" },
        { name: `${alias(joinPlan.id)}_j1`, type: "string" },
        { name: `${alias(opened.id)}_j1`, type: "date" },
      ],
      baseFields: [basePlan, opened],
      joinFields: [joinPlan, opened],
      displayNames: {
        [alias(opened.id)]: "OpenedDate (by creator_id)",
        [`${alias(opened.id)}_j1`]: "OpenedDate (by approver_id)",
      },
      leftSourceName: "support_tickets",
      joinTableName: "saas_subscriptions",
      tableNamesById: new Map([
        [baseTableId, "support_tickets"],
        [joinTableId, "saas_subscriptions"],
      ]),
    });

    expect(
      repeatJoin.map(({ label, highlight }) => ({ label, highlight })),
    ).toEqual([
      { label: "Plan (support_tickets)", highlight: "base" },
      { label: "OpenedDate (by creator_id)", highlight: "base" },
      { label: "Plan (saas_subscriptions)", highlight: "join" },
      { label: "OpenedDate (by approver_id)", highlight: "join" },
    ]);
    expect(repeatJoin[1]?.format?.(epoch)).toBe("Oct 5, 2026");
    expect(repeatJoin[3]?.format?.(epoch)).toBe("Oct 5, 2026");
  });

  it("drops a stale join-key selection when the target table changes", () => {
    expect(resolveActiveJoinField(basePlan.id, [basePlan, churned])).toBe(
      basePlan,
    );
    expect(resolveActiveJoinField(joinPlan.id, [basePlan, churned])).toBeNull();
    expect(resolveActiveJoinField(null, [basePlan])).toBeNull();
  });
});
