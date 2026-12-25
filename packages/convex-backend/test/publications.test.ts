import { beforeEach, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { cmd, type Command, type UUID } from "@dashframe/types";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import { revertPart } from "../convex/publicationMerge";
const modules = import.meta.glob("../convex/**/*.ts");
const makeTest = () => convexTest(schema, modules);
let t: ReturnType<typeof makeTest>;
beforeEach(() => {
  t = makeTest();
});
const user = (workspaceId = "w") =>
  t.withIdentity({
    subject: "u",
    workspaceId,
    principalKind: "user",
    userId: "u",
  });
const service = () =>
  t.withIdentity({
    subject: "bot",
    workspaceId: "w",
    principalKind: "service",
    credentialId: "bot",
  });
const uuid = () => crypto.randomUUID();
const commit = (...commands: Command[]) =>
  user().mutation(api.app.commitBatch, { commands });
/** Draft as an MCP agent does, then publish as the person. */
async function publish(...commands: Command[]) {
  const identity = {
    workspaceId: "w",
    operationId: uuid(),
    principal: { kind: "user" as const, userId: "u" },
    requestHash: "a".repeat(64),
  };
  await t.mutation(internal.host.prepareHostBatch, {
    ...identity,
    commands: commands as never,
    mode: "draft",
    stagedRefs: [],
    agent: "Claude\u0000 Code ",
    intent: "Show revenue by channel",
  });
  const { result } = await t.mutation(internal.host.executeHostBatch, identity);
  const { draftId } = result as { draftId: string };
  return (await user().mutation(api.app.publishDraft, { draftId }))
    .publicationId;
}
const review = (publicationId: string) =>
  user().query(api.publications.reviewUndo, { publicationId });
async function undo(publicationId: string) {
  const { signature } = await review(publicationId);
  return (
    await user().mutation(api.publications.undoPublication, {
      publicationId,
      expectedSignature: signature,
    })
  ).publicationId;
}
const history = async (dashboardId?: string) =>
  (
    await user().query(api.publications.listPublications, {
      ...(dashboardId ? { dashboardId } : {}),
      paginationOpts: { cursor: null, numItems: 50 },
    })
  ).page;
const dashboard = (id: UUID) => user().query(api.app.getDashboard, { id });
const note = (id: string, content: string, y = 0) =>
  ({ id, type: "markdown", content, x: 0, y, width: 4, height: 3 }) as never;

/** A table, an insight over it, a chart, and a dashboard showing the chart. */
async function seed() {
  const ids = {
    source: uuid(),
    table: uuid(),
    insight: uuid(),
    chart: uuid(),
    dashboard: uuid(),
  };
  await commit(
    cmd("CreateDataSource", { id: ids.source, type: "csv", name: "Files" }),
    cmd("CreateDataTable", {
      id: ids.table,
      dataSourceId: ids.source,
      name: "Revenue",
      table: "revenue.csv",
    }),
    cmd("CreateInsight", {
      id: ids.insight,
      name: "By product",
      source: { sourceType: "dataTable", sourceId: ids.table },
    }),
    cmd("CreateVisualization", {
      id: ids.chart,
      insightId: ids.insight,
      name: "Chart",
      visualizationType: "barY",
      encoding: {},
      spec: {},
    } as never),
    cmd("CreateDashboard", { id: ids.dashboard, name: "Board" }),
    cmd("AddDashboardItem", {
      dashboardId: ids.dashboard,
      item: {
        id: uuid(),
        type: "visualization",
        visualizationId: ids.chart,
        x: 0,
        y: 0,
        width: 4,
        height: 3,
      },
    } as never),
  );
  return ids;
}

describe("publish history", () => {
  it("names the agent on the record and on everything it created", async () => {
    const ids = await seed(),
      insight = uuid(),
      chart = uuid();
    await publish(
      cmd("CreateInsight", {
        id: insight,
        name: "By channel",
        source: { sourceType: "dataTable", sourceId: ids.table },
      }),
      cmd("CreateVisualization", {
        id: chart,
        insightId: insight,
        name: "Channels",
        visualizationType: "barY",
        encoding: {},
        spec: {},
      } as never),
    );
    expect(await history()).toEqual([
      expect.objectContaining({
        action: "publish",
        publishedBy: "user:u",
        author: { kind: "agent", via: "host", name: "Claude Code" },
        title: 'Create insight "By channel"',
        intent: "Show revenue by channel",
        steps: [
          { summary: 'Create insight "By channel"', artifactId: insight },
          { summary: 'Create chart "Channels"', artifactId: chart },
        ],
        artifacts: expect.arrayContaining([
          {
            kind: "insight",
            id: insight,
            name: "By channel",
            change: "create",
          },
        ]),
      }),
    ]);
    const made = await t.run(async (ctx) => [
      ...(await ctx.db.query("insights").collect()),
      ...(await ctx.db.query("visualizations").collect()),
    ]);
    expect(
      made
        .filter((r) => new Set<string>([insight, chart]).has(r.id))
        .map((r) => r.createdBy),
    ).toEqual([
      { kind: "agent", name: "Claude Code" },
      { kind: "agent", name: "Claude Code" },
    ]);
  });

  it("lists on a dashboard a change to the insight behind one of its charts", async () => {
    const ids = await seed();
    const publicationId = await publish(
      cmd("RenameNode", { id: ids.insight, name: "By channel" }),
    );
    expect((await history(ids.dashboard)).map((p) => p.publicationId)).toEqual([
      publicationId,
    ]);
    expect(await history(uuid())).toEqual([]);
  });

  it("pages newest first and stays inside its workspace and to people", async () => {
    const ids = await seed();
    const made: string[] = [];
    for (const name of ["A", "B", "C"])
      made.push(await publish(cmd("RenameNode", { id: ids.dashboard, name })));
    const first = await user().query(api.publications.listPublications, {
      dashboardId: ids.dashboard,
      paginationOpts: { cursor: null, numItems: 2 },
    });
    const second = await user().query(api.publications.listPublications, {
      dashboardId: ids.dashboard,
      paginationOpts: { cursor: first.continueCursor, numItems: 2 },
    });
    expect([...first.page, ...second.page].map((p) => p.publicationId)).toEqual(
      made.reverse(),
    );
    await expect(
      user("other").query(api.publications.reviewUndo, {
        publicationId: made[0]!,
      }),
    ).rejects.toThrow("Publish not found");
    await expect(
      service().query(api.publications.reviewUndo, { publicationId: made[0]! }),
    ).rejects.toThrow("User permission required");
  });
});

describe("undo", () => {
  it("takes back creations and edits, then restores them on a second undo", async () => {
    const ids = await seed(),
      added = uuid(),
      insight = uuid();
    const before = await dashboard(ids.dashboard);
    const publicationId = await publish(
      cmd("RenameNode", { id: ids.dashboard, name: "Agent board" }),
      cmd("AddDashboardItem", {
        dashboardId: ids.dashboard,
        item: note(added, "Web leads", 3),
      }),
      cmd("CreateInsight", {
        id: insight,
        name: "Extra",
        source: { sourceType: "dataTable", sourceId: ids.table },
      }),
    );
    const published = await dashboard(ids.dashboard);
    expect((await review(publicationId)).effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: ids.dashboard,
          effect: "revert",
          editedSince: false,
          overwrites: [],
        }),
        expect.objectContaining({ id: insight, effect: "remove" }),
      ]),
    );
    const undone = await undo(publicationId);
    expect(await dashboard(ids.dashboard)).toMatchObject({
      name: before!.name,
      items: before!.items,
    });
    expect(await user().query(api.app.getInsight, { id: insight })).toBeNull();
    await expect(review(publicationId)).rejects.toThrow("already undone");

    await undo(undone);
    expect(await dashboard(ids.dashboard)).toMatchObject({
      name: "Agent board",
      items: published!.items,
    });
    expect(
      await user().query(api.app.getInsight, { id: insight }),
    ).toMatchObject({ name: "Extra" });
    expect((await history()).map((p) => [p.action, !!p.undoneAt])).toEqual([
      ["restore", false],
      ["undo", true],
      ["publish", false],
    ]);
  });

  it("keeps later edits elsewhere and names the ones it drops", async () => {
    const ids = await seed(),
      agentNote = uuid(),
      mine = uuid();
    const publicationId = await publish(
      cmd("RenameNode", { id: ids.dashboard, name: "Agent board" }),
      cmd("AddDashboardItem", {
        dashboardId: ids.dashboard,
        item: note(agentNote, "Web leads", 3),
      }),
    );
    await commit(
      cmd("AddDashboardItem", {
        dashboardId: ids.dashboard,
        item: note(mine, "My note", 6),
      }),
    );
    const kept = await review(publicationId);
    expect(kept.effects).toEqual([
      expect.objectContaining({ editedSince: true, overwrites: [] }),
    ]);
    await commit(cmd("RenameNode", { id: ids.dashboard, name: "My board" }));
    expect((await review(publicationId)).effects[0]!.overwrites).toEqual([
      "name",
    ]);
    // What the person confirmed no longer describes the undo.
    await expect(
      user().mutation(api.publications.undoPublication, {
        publicationId,
        expectedSignature: kept.signature,
      }),
    ).rejects.toThrow("Undo changed since review");
    await undo(publicationId);
    const after = await dashboard(ids.dashboard);
    expect(after!.name).toBe("Board");
    expect(after!.items.map((item) => item.id)).toContain(mine);
    expect(after!.items.map((item) => item.id)).not.toContain(agentNote);
  });

  it("says what later work on a created insight goes with it or breaks", async () => {
    const ids = await seed(),
      insight = uuid(),
      chart = uuid(),
      derived = uuid();
    const publicationId = await publish(
      cmd("CreateInsight", {
        id: insight,
        name: "By channel",
        source: { sourceType: "dataTable", sourceId: ids.table },
      }),
    );
    await commit(
      cmd("CreateVisualization", {
        id: chart,
        insightId: insight,
        name: "My chart",
        visualizationType: "barY",
        encoding: {},
        spec: {},
      } as never),
      cmd("AddDashboardItem", {
        dashboardId: ids.dashboard,
        item: {
          id: uuid(),
          type: "visualization",
          visualizationId: chart,
          x: 0,
          y: 3,
          width: 4,
          height: 3,
        },
      } as never),
      cmd("CreateInsight", {
        id: derived,
        name: "Derived",
        source: { sourceType: "insight", sourceId: insight },
      }),
    );
    const { alsoAffected } = await review(publicationId);
    expect(alsoAffected.map(({ id, effect }) => [id, effect]).sort()).toEqual(
      [
        [chart, "remove"],
        [ids.dashboard, "losesTiles"],
        [derived, "breaks"],
      ].sort(),
    );
    await undo(publicationId);
    expect((await dashboard(ids.dashboard))!.items).toHaveLength(1);
  });

  it("refuses an undo that would make two insights read each other", async () => {
    const ids = await seed(),
      derived = uuid();
    const table = { sourceType: "dataTable", sourceId: ids.table } as const,
      from = (sourceId: UUID) => ({ sourceType: "insight", sourceId }) as const;
    await commit(
      cmd("CreateInsight", {
        id: derived,
        name: "Derived",
        source: from(ids.insight),
      }),
    );
    const publicationId = await publish(
      cmd("SetInsightSource", { id: derived, source: table }),
    );
    await commit(
      cmd("SetInsightSource", { id: ids.insight, source: from(derived) }),
    );
    expect((await review(publicationId)).blocked).toBe("dependedOn");
  });

  it("names charts that use a field only the published selection offered", async () => {
    const ids = await seed(),
      kept = uuid(),
      dropped = uuid(),
      derived = uuid(),
      chart = uuid();
    const field = (id: UUID, name: string) =>
      ({
        id,
        name,
        columnName: name,
        tableId: ids.table,
        type: "string",
      }) as never;
    await commit(
      cmd("AddField", { nodeId: ids.table, field: field(kept, "kept") }),
      cmd("AddField", { nodeId: ids.table, field: field(dropped, "dropped") }),
      cmd("SelectFields", { id: ids.insight, fieldIds: [kept] }),
    );
    // An empty selection offers every field.
    const publicationId = await publish(
      cmd("SelectFields", { id: ids.insight, fieldIds: [] }),
    );
    // One chart reads the insight directly, one through another insight.
    await commit(
      cmd("SetChartEncoding", {
        id: ids.chart,
        encoding: { x: `field:${dropped}` },
      } as never),
      cmd("CreateInsight", {
        id: derived,
        name: "Derived",
        source: { sourceType: "insight", sourceId: ids.insight },
      }),
      cmd("CreateVisualization", {
        id: chart,
        insightId: derived,
        name: "Through",
        visualizationType: "barY",
        encoding: { x: `field:${dropped}` },
        spec: {},
      } as never),
    );
    expect(
      (await review(publicationId)).alsoAffected.map((a) => [a.id, a.effect]),
    ).toEqual(
      expect.arrayContaining([
        [ids.chart, "breaks"],
        [chart, "breaks"],
      ]),
    );
  });

  it("reloads a source's tables when its settings go back", async () => {
    const ids = await seed();
    const publicationId = await publish(
      cmd("SetDataSourceConfig", { id: ids.source, extra: { region: "eu" } }),
    );
    const token = () =>
      t.run(
        async (ctx) =>
          (await ctx.db.query("dataTables").first())!.refreshRevision,
      );
    const published = await token();
    expect((await review(publicationId)).alsoAffected).toEqual([]);
    await undo(publicationId);
    expect(await token()).not.toBe(published);
  });

  it("restores a deleted chart with its tile, but not a deleted table", async () => {
    const ids = await seed();
    const tiles = (await dashboard(ids.dashboard))!.items;
    await undo(await publish(cmd("DeleteNode", { id: ids.chart })));
    expect(
      await user().query(api.app.getVisualization, { id: ids.chart }),
    ).toMatchObject({ name: "Chart", insightId: ids.insight });
    expect((await dashboard(ids.dashboard))!.items).toEqual(tiles);

    const gone = await publish(cmd("DeleteNode", { id: ids.table }));
    const blocked = await review(gone);
    expect(blocked.blocked).toBe("dataDeleted");
    await expect(
      user().mutation(api.publications.undoPublication, {
        publicationId: gone,
        expectedSignature: blocked.signature,
      }),
    ).rejects.toThrow("Undo blocked");
  });

  it("never stores a credential or puts a table back on old rows", async () => {
    const ids = await seed(),
      secret = "secret:00000000-0000-4000-8000-000000000000",
      frame = uuid();
    await t.run(async (ctx) => {
      const source = (await ctx.db.query("dataSources").first())!;
      await ctx.db.patch(source._id, { config: { apiKey: secret } });
    });
    const publicationId = await publish(
      cmd("RenameNode", { id: ids.source, name: "Agent files" }),
      cmd("RenameNode", { id: ids.table, name: "Agent revenue" }),
    );
    await t.run(async (ctx) => {
      const table = (await ctx.db.query("dataTables").first())!;
      await ctx.db.patch(table._id, { dataFrameId: frame });
    });
    expect(
      JSON.stringify(
        await t.run((ctx) => ctx.db.query("publicationChanges").collect()),
      ),
    ).not.toContain("secret:");
    await undo(publicationId);
    const [source, table] = await t.run(async (ctx) => [
      await ctx.db.query("dataSources").first(),
      await ctx.db.query("dataTables").first(),
    ]);
    expect(source).toMatchObject({ name: "Files", config: { apiKey: secret } });
    expect(table).toMatchObject({ name: "Revenue", dataFrameId: frame });
  });
});

describe("revertPart", () => {
  const item = (id: string, x = 0) => ({ id, x });
  it.each([
    [
      "restores an order nobody has touched since",
      [item("a"), item("b")],
      [item("b"), item("a")],
      [item("b"), item("a"), item("mine")],
      [item("a"), item("b"), item("mine")],
      0,
    ],
    [
      "keeps an order changed since",
      [item("a"), item("b"), item("c")],
      [item("b"), item("a"), item("c")],
      [item("c"), item("b"), item("a")],
      [item("c"), item("b"), item("a")],
      0,
    ],
    [
      "puts back what the publish removed, in place",
      ["a", "b", "c"],
      ["a", "c"],
      ["a", "c", "d"],
      ["a", "b", "c", "d"],
      0,
    ],
    [
      "keeps what someone added to a container the publish created",
      [item("a")],
      [{ ...item("a"), overrides: { filters: [{ field: "x", value: 1 }] } }],
      [
        {
          ...item("a"),
          overrides: {
            filters: [
              { field: "x", value: 1 },
              { field: "y", value: 2 },
            ],
            limit: 5,
          },
        },
      ],
      [
        {
          ...item("a"),
          overrides: { filters: [{ field: "y", value: 2 }], limit: 5 },
        },
      ],
      0,
    ],
    [
      "drops a later edit to an entry the publish added",
      [],
      [item("a")],
      [item("a", 5)],
      [],
      1,
    ],
    [
      "leaves deleted what someone deleted since",
      [item("a", 1), item("b")],
      [item("a", 2), item("b")],
      [item("b")],
      [item("b")],
      0,
    ],
  ])("%s", (_name, before, after, current, expected, dropped) => {
    const overwritten: string[][] = [];
    expect(
      revertPart(before, after, current, ["layout"], (path) =>
        overwritten.push(path),
      ),
    ).toEqual(expected);
    expect(overwritten).toHaveLength(dropped);
  });
});
