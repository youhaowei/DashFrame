import { beforeEach, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { cmd } from "@dashframe/types";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";

const modules = import.meta.glob("../convex/**/*.ts");
const makeTest = () => convexTest(schema, modules);
let t: ReturnType<typeof makeTest>;
const user = (workspaceId = "w") =>
  t.withIdentity({
    subject: "u",
    workspaceId,
    principalKind: "user",
    userId: "u",
  });
const agent = () =>
  t.withIdentity({
    subject: "bot",
    workspaceId: "w",
    principalKind: "service",
    credentialId: "bot",
  });
const tableId = crypto.randomUUID();
const [region, email, pay, amount] = [1, 2, 3, 4].map(() =>
  crypto.randomUUID(),
) as [string, string, string, string];

beforeEach(async () => {
  t = makeTest();
  const sourceId = crypto.randomUUID();
  const field = (id: string, name: string, sensitivity?: string) => ({
    id,
    tableId,
    name,
    columnName: name,
    type: "string",
    ...(sensitivity ? { sensitivity } : {}),
  });
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("CreateDataSource", { id: sourceId, type: "csv", name: "Source" }),
      cmd("CreateDataTable", {
        id: tableId,
        dataSourceId: sourceId,
        name: "Orders",
        table: "orders.csv",
        fields: [
          field(region, "region"),
          field(email, "email"),
          field(pay, "pay", "sensitive"),
          field(amount, "amount", "cleared"),
        ] as never,
      }),
    ],
  });
});

const ask = (fieldIds: string[], reason = "Totals by region") =>
  agent().mutation(api.columnReviews.request, { tableId, fieldIds, reason });
const decide = (fieldId: string, sensitivity: "cleared" | "sensitive") =>
  user().mutation(api.app.commitBatch, {
    commands: [
      cmd("UpdateField", {
        nodeId: tableId,
        fieldId,
        updates: { sensitivity },
      }),
    ],
  });
const waiting = () => user().query(api.columnReviews.listWaiting, {});

it("asks only about undecided columns and waits until each one is decided", async () => {
  const first = await ask([region, email, pay, amount]);
  expect(first).toMatchObject({
    status: "pending",
    columns: [{ id: region }, { id: email }],
    notRequested: [
      { id: pay, sensitivity: "sensitive" },
      { id: amount, sensitivity: "cleared" },
    ],
  });
  // Asking again, even for fewer columns, does not pile up requests.
  expect((await ask([email])).requestId).toBe(first.requestId);

  const [entry] = await waiting();
  expect(entry!.fields.map(({ id }) => id)).toEqual([region, email]);
  // Asking changed nothing about what agents may read.
  expect(entry!.fields.every(({ sensitivity }) => !sensitivity)).toBe(true);

  await decide(region, "cleared");
  expect((await waiting())[0]!.fields.map(({ id }) => id)).toEqual([email]);
  await decide(email, "sensitive");
  expect(await waiting()).toEqual([]);
  expect(await ask([region, email])).toMatchObject({
    requestId: null,
    status: "nothing_to_review",
  });
});

it("keeps requests inside their workspace and out of agents' view", async () => {
  await ask([region]);
  expect(await user("other").query(api.columnReviews.listWaiting, {})).toEqual(
    [],
  );
  await expect(
    user("other").mutation(api.columnReviews.request, {
      tableId,
      fieldIds: [region],
      reason: "x",
    }),
  ).rejects.toThrow("Data table not found");
  await expect(
    agent().query(api.columnReviews.listWaiting, {}),
  ).rejects.toThrow("User permission required");
  await expect(ask([crypto.randomUUID()])).rejects.toThrow("No column");
});
