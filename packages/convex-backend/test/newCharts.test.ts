import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { cmd, type UUID } from "@dashframe/types";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";

const modules = import.meta.glob("../convex/**/*.ts");
const makeTest = () => convexTest(schema, modules);
let t: ReturnType<typeof makeTest>;
beforeEach(() => {
  t = makeTest();
});
afterEach(() => vi.unstubAllEnvs());

const uuid = () => crypto.randomUUID() as UUID;
const as = (userId = "u", workspaceId = "w") =>
  t.withIdentity({
    subject: userId,
    workspaceId,
    principalKind: "user",
    userId,
  });

async function seed(workspaceId = "w") {
  const sourceId = uuid(),
    tableId = uuid(),
    reportId = uuid();
  await as("u", workspaceId).mutation(api.app.commitBatch, {
    commands: [
      cmd("CreateDataSource", { id: sourceId, type: "csv", name: "S" }),
      cmd("CreateDataTable", {
        id: tableId,
        dataSourceId: sourceId,
        name: "T",
        table: "t.csv",
      }),
      cmd("CreateDashboard", { id: reportId, name: "R" }),
    ],
  });
  return { tableId, reportId };
}

const createInsight = (id: UUID, tableId: UUID) =>
  cmd("CreateInsight", {
    id,
    name: "I",
    source: { sourceType: "dataTable", sourceId: tableId },
  });

async function startChart(
  { tableId, reportId }: { tableId: UUID; reportId: UUID },
  who = as(),
) {
  const insightId = uuid(),
    chartId = uuid();
  await who.mutation(api.newCharts.start, {
    reportId,
    chartId,
    command: createInsight(insightId, tableId),
  });
  return { insightId, chartId, reportId };
}

const landCommands = (chart: {
  insightId: UUID;
  chartId: UUID;
  reportId: UUID;
}) => [
  cmd("CreateVisualization", {
    id: chart.chartId,
    name: "C",
    insightId: chart.insightId,
    visualizationType: "barY",
    spec: {},
    encoding: {},
  }),
  cmd("AddDashboardItem", {
    dashboardId: chart.reportId,
    item: {
      id: uuid(),
      type: "visualization",
      visualizationId: chart.chartId,
      x: 0,
      y: 0,
      width: 6,
      height: 6,
    },
  }),
];

const listed = (reportId: string, who = as()) =>
  who.query(api.newCharts.list, { reportId });
const insight = (id: string, who = as()) =>
  who.query(api.app.getInsight, { id });

describe("start", () => {
  it("marks the chart as its starter's alone, before the project is initialized", async () => {
    await expect(as().query(api.app.projectInfo, {})).rejects.toThrow(
      "not initialized",
    );
    const report = await seed();
    const chart = await startChart(report);
    expect(await listed(report.reportId)).toEqual([
      { insightId: chart.insightId, chartId: chart.chartId },
    ]);
    // Another account in the same workspace, and the same account in another
    // workspace, do not see it.
    expect(await listed(report.reportId, as("u2"))).toEqual([]);
    expect(await listed(report.reportId, as("u", "w2"))).toEqual([]);
    // The mark never leaves the server.
    expect(await insight(chart.insightId)).not.toHaveProperty("newChart");
    // Nor is its still-empty insight handed out as a reusable draft.
    const draft = await as("u2").mutation(api.app.commitBatch, {
      commands: [
        cmd("GetOrCreateInsightDraft", {
          id: uuid(),
          name: "D",
          source: { sourceType: "dataTable", sourceId: report.tableId },
        }),
      ],
    });
    const { id: draftId } = (draft.results[0] as { value: { id: string } })
      .value;
    expect(draftId).toEqual(expect.any(String));
    expect(draftId).not.toBe(chart.insightId);
  });

  it("creates nothing it cannot mark, and nothing but an insight", async () => {
    const report = await seed();
    const chart = await startChart(report);
    // The insight id is taken: the create fails and nothing is marked twice.
    await expect(
      as().mutation(api.newCharts.start, {
        reportId: report.reportId,
        chartId: uuid(),
        command: createInsight(chart.insightId, report.tableId),
      }),
    ).rejects.toThrow("already exists");
    const missingReport = uuid();
    await expect(
      as().mutation(api.newCharts.start, {
        reportId: uuid(),
        chartId: uuid(),
        command: createInsight(missingReport, report.tableId),
      }),
    ).rejects.toThrow("Report not found");
    expect(await insight(missingReport)).toBeNull();
    await expect(
      as().mutation(api.newCharts.start, {
        reportId: report.reportId,
        chartId: uuid(),
        command: cmd("RenameNode", { id: report.tableId, name: "X" }),
      }),
    ).rejects.toThrow("starts with its insight");
    await expect(
      t
        .withIdentity({
          subject: "bot",
          workspaceId: "w",
          principalKind: "service",
          credentialId: "bot",
        })
        .mutation(api.newCharts.start, {
          reportId: report.reportId,
          chartId: uuid(),
          command: createInsight(uuid(), report.tableId),
        }),
    ).rejects.toThrow("User permission required");
    expect(await listed(report.reportId)).toHaveLength(1);
  });

  it("refuses a chart the list could not show", async () => {
    const report = await seed();
    for (let i = 0; i < 50; i++) await startChart(report);
    const past = uuid();
    await expect(
      as().mutation(api.newCharts.start, {
        reportId: report.reportId,
        chartId: uuid(),
        command: createInsight(past, report.tableId),
      }),
    ).rejects.toThrow("unsaved charts first");
    expect(await insight(past)).toBeNull();
    expect(await listed(report.reportId)).toHaveLength(50);
  });
});

describe("land", () => {
  it("saves the chart and ends it being unfinished, so deleting it later does not bring it back", async () => {
    const report = await seed();
    const chart = await startChart(report);
    await as().mutation(api.newCharts.land, {
      insightId: chart.insightId,
      chartId: chart.chartId,
      commands: landCommands(chart),
    });
    expect(await listed(report.reportId)).toEqual([]);
    // A retry after a lost reply is a no-op.
    await as().mutation(api.newCharts.land, {
      insightId: chart.insightId,
      chartId: chart.chartId,
      commands: landCommands(chart),
    });
    await as().mutation(api.app.commitBatch, {
      commands: [cmd("DeleteNode", { id: chart.chartId })],
    });
    expect(await listed(report.reportId)).toEqual([]);
  });

  it("lands only the starter's chart, as its chart and its tile", async () => {
    const report = await seed();
    const chart = await startChart(report);
    await expect(
      as("u2").mutation(api.newCharts.land, {
        insightId: chart.insightId,
        chartId: chart.chartId,
        commands: landCommands(chart),
      }),
    ).rejects.toThrow("Not your unfinished chart");
    await expect(
      as().mutation(api.newCharts.land, {
        insightId: chart.insightId,
        chartId: chart.chartId,
        commands: [
          ...landCommands(chart),
          cmd("DeleteNode", { id: report.tableId }),
        ],
      }),
    ).rejects.toThrow("its chart and its tile");
    const otherReport = uuid();
    await as().mutation(api.app.commitBatch, {
      commands: [cmd("CreateDashboard", { id: otherReport, name: "R2" })],
    });
    await expect(
      as().mutation(api.newCharts.land, {
        insightId: chart.insightId,
        chartId: chart.chartId,
        commands: landCommands({ ...chart, reportId: otherReport }),
      }),
    ).rejects.toThrow("its chart and its tile");
    expect(await listed(report.reportId)).toHaveLength(1);
  });
});

describe("discard", () => {
  it("deletes the starter's unused insight, once, and only for that chart", async () => {
    const report = await seed();
    const chart = await startChart(report);
    const args = { insightId: chart.insightId, chartId: chart.chartId };
    await expect(
      as("u2").mutation(api.newCharts.discard, args),
    ).rejects.toThrow("Not your unfinished chart");
    await expect(
      as().mutation(api.newCharts.discard, { ...args, chartId: uuid() }),
    ).rejects.toThrow("Not your unfinished chart");
    expect(await insight(chart.insightId)).not.toBeNull();
    await as().mutation(api.newCharts.discard, args);
    expect(await insight(chart.insightId)).toBeNull();
    await as().mutation(api.newCharts.discard, args);
    expect(await listed(report.reportId)).toEqual([]);
  });

  it("keeps an insight something was built on since, and leaves it finished", async () => {
    const report = await seed();
    const chart = await startChart(report);
    const otherChart = uuid();
    await as().mutation(api.app.commitBatch, {
      commands: [landCommands({ ...chart, chartId: otherChart })[0]!],
    });
    await as().mutation(api.newCharts.discard, {
      insightId: chart.insightId,
      chartId: chart.chartId,
    });
    expect(await insight(chart.insightId)).not.toBeNull();
    expect(await listed(report.reportId)).toEqual([]);
  });

  it("does nothing to a chart that landed", async () => {
    const report = await seed();
    const chart = await startChart(report);
    await as().mutation(api.newCharts.land, {
      insightId: chart.insightId,
      chartId: chart.chartId,
      commands: landCommands(chart),
    });
    await as().mutation(api.newCharts.discard, {
      insightId: chart.insightId,
      chartId: chart.chartId,
    });
    expect(await insight(chart.insightId)).not.toBeNull();
  });
});

describe("claim", () => {
  /** A new chart as an older version left it: an insight and nothing else. */
  async function unmarked(report: { tableId: UUID; reportId: UUID }) {
    const insightId = uuid();
    await as().mutation(api.app.commitBatch, {
      commands: [createInsight(insightId, report.tableId)],
    });
    return { insightId, chartId: uuid(), reportId: report.reportId };
  }

  it("lets the one local user take back an older version's chart, and only an untouched one", async () => {
    const report = await seed();
    const chart = await unmarked(report);
    expect(await as().mutation(api.newCharts.claim, chart)).toBe(true);
    expect(await listed(report.reportId)).toEqual([
      { insightId: chart.insightId, chartId: chart.chartId },
    ]);
    // Marked already: no one claims it again.
    expect(await as("u2").mutation(api.newCharts.claim, chart)).toBe(false);

    const charted = await unmarked(report);
    await as().mutation(api.app.commitBatch, {
      commands: [landCommands({ ...charted, chartId: uuid() })[0]!],
    });
    expect(await as().mutation(api.newCharts.claim, charted)).toBe(false);
    const elsewhere = await unmarked(report);
    expect(
      await as().mutation(api.newCharts.claim, {
        ...elsewhere,
        reportId: uuid(),
      }),
    ).toBe(false);
    expect(
      await as().mutation(api.newCharts.claim, {
        ...elsewhere,
        insightId: uuid(),
      }),
    ).toBe(false);
  });

  describe("hosted", () => {
    const issuer = "https://runtime.test";
    const jwks = () => {
      const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      return `data:application/json;base64,${Buffer.from(JSON.stringify({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "test", alg: "RS256", use: "sig" }] })).toString("base64")}`;
    };
    const browser = (userId: string) =>
      t.withIdentity({
        issuer,
        subject: `user:${userId}`,
        userId,
        principalKind: "user",
        authority: "browser",
        workspaceId: "w",
      });
    async function admit(...subjects: string[]) {
      await record("admitted", subjects);
    }
    async function record(
      status: "admitted" | "revoked",
      subjects: readonly string[],
    ) {
      await t.run(async (ctx) => {
        for (const subject of subjects)
          await ctx.db.insert("admissions", {
            subject,
            status,
            workspaceId: "w",
            revision: 1,
            createdAt: 0,
            updatedAt: 0,
            updatedBy: "operator:test",
          });
      });
    }

    it("claims only for the workspace's one admitted user, before the project is initialized", async () => {
      const report = await seed();
      const solo = await unmarked(report);
      const shared = await unmarked(report);
      vi.stubEnv("DASHFRAME_DEPLOYMENT_MODE", "hosted");
      vi.stubEnv("DASHFRAME_AUTH_ISSUER", issuer);
      vi.stubEnv("DASHFRAME_AUTH_JWKS", jwks());
      vi.stubEnv("DASHFRAME_OPERATOR_AUTH_ISSUER", "https://operator.test");
      vi.stubEnv("DASHFRAME_OPERATOR_AUTH_JWKS", jwks());
      const discardArgs = { insightId: solo.insightId, chartId: solo.chartId };
      await admit("a");
      await expect(browser("a").query(api.app.projectInfo, {})).rejects.toThrow(
        "not initialized",
      );
      expect(await browser("a").mutation(api.newCharts.claim, solo)).toBe(true);
      // A second admitted account: an unmarked chart could be either's.
      await admit("b");
      expect(await browser("a").mutation(api.newCharts.claim, shared)).toBe(
        false,
      );
      expect(await browser("b").mutation(api.newCharts.claim, shared)).toBe(
        false,
      );
      // The claimed chart stays its claimer's: the other account can neither
      // see nor discard it.
      expect(
        await browser("b").query(api.newCharts.list, {
          reportId: report.reportId,
        }),
      ).toEqual([]);
      await expect(
        browser("b").mutation(api.newCharts.discard, discardArgs),
      ).rejects.toThrow("Not your unfinished chart");
      await browser("a").mutation(api.newCharts.discard, discardArgs);
      expect(
        await browser("a").query(api.app.getInsight, { id: solo.insightId }),
      ).toBeNull();
      expect(
        await browser("a").query(api.app.getInsight, {
          id: shared.insightId,
        }),
      ).not.toBeNull();
    });

    it("refuses when the workspace has more admissions than it reads", async () => {
      const report = await seed();
      const chart = await unmarked(report);
      vi.stubEnv("DASHFRAME_DEPLOYMENT_MODE", "hosted");
      vi.stubEnv("DASHFRAME_AUTH_ISSUER", issuer);
      vi.stubEnv("DASHFRAME_AUTH_JWKS", jwks());
      vi.stubEnv("DASHFRAME_OPERATOR_AUTH_ISSUER", "https://operator.test");
      vi.stubEnv("DASHFRAME_OPERATOR_AUTH_JWKS", jwks());
      // The caller and 49 revoked accounts first, another admitted one after.
      await admit("a");
      await record(
        "revoked",
        Array.from({ length: 49 }, (_, i) => `gone-${i}`),
      );
      await admit("b");
      expect(await browser("a").mutation(api.newCharts.claim, chart)).toBe(
        false,
      );
    });
  });
});
