import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import type { UserIdentity } from "convex/server";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import { listAll } from "./listAll";
import { admissionAuthConfig } from "../convex/admissionConfig";

const modules = import.meta.glob("../convex/**/*.ts");
const makeTest = () => convexTest(schema, modules);
let t: ReturnType<typeof makeTest>;
function publicKeySet() {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return `data:application/json;base64,${Buffer.from(JSON.stringify({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "test", alg: "RS256", use: "sig" }] })).toString("base64")}`;
}
const environment = {
  DASHFRAME_DEPLOYMENT_MODE: "hosted",
  DASHFRAME_AUTH_ISSUER: "https://runtime.test",
  DASHFRAME_AUTH_JWKS: publicKeySet(),
  DASHFRAME_OPERATOR_AUTH_ISSUER: "https://operator.test",
  DASHFRAME_OPERATOR_AUTH_JWKS: publicKeySet(),
};
beforeEach(() => {
  for (const [name, value] of Object.entries(environment))
    vi.stubEnv(name, value);
  t = makeTest();
});
afterEach(() => vi.unstubAllEnvs());

// convex-test supplies already-verified identities; these are authorization
// fixtures, not tests of JWT signature verification or deployed trust.
function host(subject = "user_a", override: Partial<UserIdentity> = {}) {
  return t.withIdentity({
    issuer: environment.DASHFRAME_AUTH_ISSUER,
    subject: `user:${subject}`,
    userId: subject,
    authority: "host",
    ...override,
  });
}
function operator(override: Partial<UserIdentity> = {}) {
  return t.withIdentity({
    issuer: environment.DASHFRAME_OPERATOR_AUTH_ISSUER,
    subject: "operator:test",
    authority: "operator",
    ...override,
  });
}
function browser(
  workspaceId: string,
  subject = "user_a",
  override: Partial<UserIdentity> = {},
) {
  return t.withIdentity({
    issuer: environment.DASHFRAME_AUTH_ISSUER,
    subject: `user:${subject}`,
    userId: subject,
    principalKind: "user",
    authority: "browser",
    workspaceId,
    ...override,
  });
}
function service(
  workspaceId: string,
  credentialId = "credential_a",
  override: Partial<UserIdentity> = {},
) {
  return t.withIdentity({
    issuer: environment.DASHFRAME_AUTH_ISSUER,
    subject: `service:${credentialId}`,
    credentialId,
    principalKind: "service",
    authority: "service",
    workspaceId,
    ...override,
  });
}
async function admit(subject = "user_a") {
  await operator().mutation(api.admission.grant, { subject });
  const result = await host(subject).mutation(api.admission.resolve, {});
  if (!result.workspaceId) throw new Error("Expected admitted workspace");
  return result.workspaceId;
}
function admissions() {
  return t.run((ctx) => ctx.db.query("admissions").take(10));
}

it("does not write for absent or revoked resolution and grant alone allocates no workspace", async () => {
  expect(await host().mutation(api.admission.resolve, {})).toEqual({
    status: "pending",
    workspaceId: null,
  });
  expect(await admissions()).toEqual([]);
  await operator().mutation(api.admission.grant, { subject: "user_a" });
  expect((await admissions())[0]?.workspaceId).toBeUndefined();
  expect(await host().query(api.admission.status, {})).toEqual({
    status: "admitted",
    workspaceId: null,
  });
  await operator().mutation(api.admission.revoke, { subject: "user_a" });
  const before = await admissions();
  expect(await host().mutation(api.admission.resolve, {})).toEqual({
    status: "revoked",
    workspaceId: null,
  });
  expect(await admissions()).toEqual(before);
  expect(await t.run((ctx) => ctx.db.query("workspaces").take(10))).toEqual([]);
});

it("allocates distinct stable mappings and preserves them through revoke and re-admission", async () => {
  const workspaceId = await admit();
  expect(workspaceId).toMatch(
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
  );
  expect(await admit("user_b")).not.toBe(workspaceId);
  const snapshot = await admissions();
  // Fresh clients read persisted state, not a process-local mapping cache.
  expect((await host().mutation(api.admission.resolve, {})).workspaceId).toBe(
    workspaceId,
  );
  expect(await admissions()).toEqual(snapshot);
  await operator().mutation(api.admission.revoke, { subject: "user_a" });
  await operator().mutation(api.admission.grant, { subject: "user_a" });
  expect((await host().mutation(api.admission.resolve, {})).workspaceId).toBe(
    workspaceId,
  );
});

it("rejects browser/control/issuer substitution and caller-selected subject or workspace", async () => {
  const workspaceId = await admit();
  for (const caller of [
    host(),
    operator({ issuer: environment.DASHFRAME_AUTH_ISSUER }),
  ]) {
    await expect(
      caller.mutation(api.admission.grant, { subject: "other" }),
    ).rejects.toThrow("authority");
    await expect(
      caller.mutation(api.admission.revoke, { subject: "user_a" }),
    ).rejects.toThrow("authority");
  }
  for (const caller of [
    browser(workspaceId),
    host("user_a", { issuer: environment.DASHFRAME_OPERATOR_AUTH_ISSUER }),
  ]) {
    await expect(caller.mutation(api.admission.resolve, {})).rejects.toThrow(
      "authority",
    );
    await expect(caller.query(api.admission.status, {})).rejects.toThrow(
      "authority",
    );
  }
  for (const caller of [
    browser(workspaceId, "user_a", { authority: "host" }),
    browser(workspaceId, "user_a", {
      issuer: environment.DASHFRAME_OPERATOR_AUTH_ISSUER,
    }),
  ])
    await expect(listAll(caller, api.app.listDataSources, {})).rejects.toThrow(
      "authority",
    );
  await expect(
    host("user_a", { subject: "user:user_b" }).mutation(
      api.admission.resolve,
      {},
    ),
  ).rejects.toThrow("identity");
  const override = { subject: "user_b", workspaceId: "chosen" };
  await expect(
    // @ts-expect-error Deliberately malformed wire input must fail runtime validation.
    host().mutation(api.admission.resolve, override),
  ).rejects.toThrow();
  // @ts-expect-error Deliberately malformed wire input must fail runtime validation.
  await expect(host().query(api.admission.status, override)).rejects.toThrow();
});

it("checks current user admission and workspace ownership for existing browser identities", async () => {
  const a = await admit();
  const b = await admit("user_b");
  const client = browser(a);
  expect(await listAll(client, api.app.listDataSources, {})).toEqual([]);
  await expect(
    listAll(browser(b), api.app.listDataSources, {}),
  ).rejects.toThrow("admission");
  await expect(
    listAll(browser(a, "unadmitted"), api.app.listDataSources, {}),
  ).rejects.toThrow("admission");
  await operator().mutation(api.admission.revoke, { subject: "user_a" });
  await expect(listAll(client, api.app.listDataSources, {})).rejects.toThrow(
    "admission",
  );
  await expect(
    client.mutation(api.app.draftBatch, { commands: [] }),
  ).rejects.toThrow("admission");
  expect(await host().query(api.admission.status, {})).toEqual({
    status: "revoked",
    workspaceId: null,
  });
});

it("requires operator subjects to name an operator without whitespace or control characters", async () => {
  await admit();
  const before = await admissions();
  for (const subject of [
    "user:test",
    "operator:",
    "operator:test user",
    "operator:\u0000test",
  ]) {
    const caller = operator({ subject });
    await expect(
      caller.mutation(api.admission.grant, { subject: "new_user" }),
    ).rejects.toThrow("operator identity");
    await expect(
      caller.mutation(api.admission.revoke, { subject: "user_a" }),
    ).rejects.toThrow("operator identity");
  }
  expect(await admissions()).toEqual(before);
});

it("compares normalized URLs only for issuer separation and retains exact JWT issuer matching", async () => {
  for (const alias of ["https://runtime.test/", "https://RUNTIME.TEST"]) {
    expect(() =>
      admissionAuthConfig({
        ...environment,
        DASHFRAME_OPERATOR_AUTH_ISSUER: alias,
      }),
    ).toThrow("issuers must differ");
  }
  const runtimeIssuer = "https://RUNTIME.TEST:443/auth";
  const config = admissionAuthConfig({
    ...environment,
    DASHFRAME_AUTH_ISSUER: runtimeIssuer,
  });
  expect(config.providers[0]).toMatchObject({ issuer: runtimeIssuer });
  vi.stubEnv("DASHFRAME_AUTH_ISSUER", runtimeIssuer);
  expect(
    await host("user_a", { issuer: runtimeIssuer }).query(
      api.admission.status,
      {},
    ),
  ).toEqual({ status: "pending", workspaceId: null });
  await expect(
    host("user_a", { issuer: new URL(runtimeIssuer).href }).query(
      api.admission.status,
      {},
    ),
  ).rejects.toThrow("authority");
});

it("denies unmapped and foreign services and checks owner admission plus credential revocation", async () => {
  const a = await admit();
  const b = await admit("user_b");
  const client = service(a);
  await expect(listAll(client, api.app.listDataSources, {})).rejects.toThrow(
    "ownership",
  );
  await t.run((ctx) =>
    ctx.db.insert("credentialOwners", {
      credentialId: "credential_a",
      subject: "user_a",
      workspaceId: a,
    }),
  );
  expect(await listAll(client, api.app.listDataSources, {})).toEqual([]);
  await expect(
    listAll(service(b), api.app.listDataSources, {}),
  ).rejects.toThrow("ownership");
  await expect(
    listAll(
      service(a, "credential_a", { subject: "service:other" }),
      api.app.listDataSources,
      {},
    ),
  ).rejects.toThrow("identity");
  await operator().mutation(api.admission.revoke, { subject: "user_a" });
  await expect(listAll(client, api.app.listDataSources, {})).rejects.toThrow(
    "admission",
  );
  await operator().mutation(api.admission.grant, { subject: "user_a" });
  await t.mutation(internal.host.revokeCredential, {
    workspaceId: a,
    credentialId: "credential_a",
  });
  await expect(listAll(client, api.app.listDataSources, {})).rejects.toThrow(
    "revoked",
  );
});

it("fails closed for missing or unknown mode and preserves explicit local principals", async () => {
  const local = t.withIdentity({
    subject: "local-user",
    userId: "local-user",
    principalKind: "user",
    workspaceId: "local",
  });
  for (const mode of [undefined, "unknown"]) {
    vi.stubEnv("DASHFRAME_DEPLOYMENT_MODE", mode);
    await expect(listAll(local, api.app.listDataSources, {})).rejects.toThrow(
      "DASHFRAME_DEPLOYMENT_MODE",
    );
  }
  vi.stubEnv("DASHFRAME_DEPLOYMENT_MODE", "local");
  expect(await listAll(local, api.app.listDataSources, {})).toEqual([]);
  await expect(host().query(api.admission.status, {})).rejects.toThrow(
    "local mode",
  );
  await expect(
    listAll(browser("local"), api.app.listDataSources, {}),
  ).rejects.toThrow("local mode");
});

it("pins separate operator issuer, audience and RSA keys and rejects unsafe trust configurations", () => {
  const config = admissionAuthConfig(environment);
  expect(config.providers).toMatchObject([
    { issuer: environment.DASHFRAME_AUTH_ISSUER, applicationID: "dashframe" },
    {
      issuer: environment.DASHFRAME_OPERATOR_AUTH_ISSUER,
      applicationID: "dashframe-operator",
    },
  ]);
  expect(() =>
    admissionAuthConfig({
      ...environment,
      DASHFRAME_OPERATOR_AUTH_ISSUER: environment.DASHFRAME_AUTH_ISSUER,
    }),
  ).toThrow("issuers must differ");
  const runtime = JSON.parse(
    Buffer.from(
      environment.DASHFRAME_AUTH_JWKS.split(",")[1]!,
      "base64",
    ).toString(),
  ) as { keys: Array<{ n: string; kid: string }> };
  runtime.keys[0]!.kid = "different-kid-same-key";
  const sameKey = `data:application/json;base64,${Buffer.from(JSON.stringify(runtime)).toString("base64")}`;
  expect(() =>
    admissionAuthConfig({
      ...environment,
      DASHFRAME_OPERATOR_AUTH_JWKS: sameKey,
    }),
  ).toThrow("RSA keys must differ");
  for (const change of [
    { DASHFRAME_DEPLOYMENT_MODE: undefined },
    { DASHFRAME_OPERATOR_AUTH_JWKS: undefined },
    { DASHFRAME_OPERATOR_AUTH_JWKS: "https://mutable.test/jwks" },
    { DASHFRAME_OPERATOR_AUTH_ISSUER: "http://operator.test" },
  ])
    expect(() => admissionAuthConfig({ ...environment, ...change })).toThrow();
});

it("never assigns a revoked user's unfinished chart to the only remaining admission", async () => {
  const workspaceId = await admit();
  await operator().mutation(api.admission.grant, { subject: "user_b" });
  const reportId = crypto.randomUUID(),
    chartId = crypto.randomUUID(),
    insightId = crypto.randomUUID();
  await t.run(async (ctx) => {
    const b = await ctx.db
      .query("admissions")
      .withIndex("by_subject", (q) => q.eq("subject", "user_b"))
      .unique();
    await ctx.db.patch(b!._id, { workspaceId });
    await ctx.db.insert("insights", {
      workspaceId,
      id: insightId,
      name: "Private",
      revision: 1,
      createdAt: 1,
      newChart: { owner: "user:user_a", chartId, reportId },
    });
  });
  await operator().mutation(api.admission.revoke, { subject: "user_a" });
  await expect(
    browser(workspaceId).mutation(api.charts.discard, {
      chartId,
      insightId,
      revision: 1,
    }),
  ).rejects.toThrow("admission");
  const b = browser(workspaceId, "user_b");
  await b.mutation(api.charts.retireUnowned, { reportId });
  expect(await listAll(b, api.app.listInsights, {})).toEqual([]);
  expect(
    (await t.run((ctx) => ctx.db.query("insights").unique()))?.newChart?.owner,
  ).toBe("user:user_a");
});
