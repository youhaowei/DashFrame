import type { SecretResolver, UUID } from "@dashframe/engine";
import { tableFromIPC } from "apache-arrow";
import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vite-plus/test";

import {
  makeBigQueryConnector,
  type BigQueryConnectorConfig,
} from "./connector.js";
import type { BigQueryField } from "./values.js";

const TABLE_ID = "11111111-1111-4111-8111-111111111111" as UUID;
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const KEY = JSON.stringify({
  type: "service_account",
  project_id: "key-project",
  client_email: "reader@key-project.iam.gserviceaccount.com",
  private_key: privateKey,
  token_uri: "https://attacker.example/token",
});

type Cell = { v: unknown };
interface FakeTable {
  type?: string;
  schema: BigQueryField[];
  /** Each inner array is one page of `tabledata.list`. */
  pages: unknown[][][];
}

const cells = (values: unknown[]): { f: Cell[] } => ({
  f: values.map((v) => ({ v })),
});

/** Answers the BigQuery REST calls the connector makes for one dataset. */
function connectorFor(
  tables: Record<string, FakeTable>,
  config: BigQueryConnectorConfig = {},
  raw = KEY,
) {
  const requests: URL[] = [];
  const assertions: string[] = [];
  const respond = (url: URL): unknown => {
    // /bigquery/v2/projects/{p}/datasets/{d}/tables/{t}/data
    const [project, , dataset, , table, data] = url.pathname
      .split("/")
      .slice(4);
    if (!project) return undefined;
    if (!dataset)
      return { datasets: [{ datasetReference: { datasetId: "sales" } }] };
    if (!table)
      return {
        tables: Object.entries(tables).map(([tableId, { type }]) => ({
          type: type ?? "TABLE",
          tableReference: { tableId },
        })),
      };
    const found = tables[table];
    if (!found) return undefined;
    if (!data) return { schema: { fields: found.schema } };
    const page = Number(url.searchParams.get("pageToken") ?? 0);
    return {
      rows: found.pages[page]?.map(cells),
      ...(page + 1 < found.pages.length ? { pageToken: String(page + 1) } : {}),
    };
  };
  const fakeFetch = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    requests.push(url);
    if (url.href === "https://oauth2.googleapis.com/token") {
      assertions.push((init!.body as URLSearchParams).get("assertion")!);
      return Response.json({ access_token: "short-lived" });
    }
    const authorized =
      new Headers(init?.headers).get("Authorization") === "Bearer short-lived";
    const body = authorized ? respond(url) : undefined;
    return body
      ? Response.json(body)
      : new Response(null, { status: authorized ? 404 : 401 });
  }) as typeof fetch;
  const auth: SecretResolver = (use) => use(raw);
  return {
    connector: makeBigQueryConnector(auth, config, {
      fetch: fakeFetch,
      now: () => 1_700_000_000_000,
    }),
    requests,
    assertions,
  };
}

const rowsOf = (result: { arrowBuffer: string }) =>
  tableFromIPC(Buffer.from(result.arrowBuffer, "base64"))
    .toArray()
    .map((row) => ({ ...row.toJSON() }) as Record<string, unknown>);

async function streamed(
  batches: AsyncIterable<{ arrowBuffer: string; rowCount: number }>,
) {
  const results = [];
  for await (const batch of batches) results.push(batch);
  return results;
}

const ID: BigQueryField = { name: "id", type: "INTEGER" };

describe("BigQueryConnector sign-in", () => {
  it("signs a read-only assertion for Google, never for the key's own token_uri", async () => {
    const { connector, requests, assertions } = connectorFor({
      orders: { schema: [ID], pages: [] },
    });
    await connector.connect();

    const [header, claims, signature] = assertions[0]!.split(".");
    expect(
      verify(
        "RSA-SHA256",
        Buffer.from(`${header}.${claims}`),
        publicKey,
        Buffer.from(signature!, "base64url"),
      ),
    ).toBe(true);
    expect(
      JSON.parse(Buffer.from(claims!, "base64url").toString()),
    ).toMatchObject({
      iss: "reader@key-project.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/cloud-platform.read-only",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_700_000_000,
    });
    expect(new Set(requests.map(({ host }) => host))).toEqual(
      new Set(["oauth2.googleapis.com", "bigquery.googleapis.com"]),
    );
  });

  it.each([
    ["not json", "not valid JSON"],
    ["null", "not a service account key"],
    [JSON.stringify({ type: "authorized_user" }), "not a service account key"],
  ])("rejects %s in the form without echoing it", (apiKey, message) => {
    const { connector } = connectorFor({});
    expect(connector.validate({ apiKey }).errors?.apiKey).toContain(message);
  });

  it.each(["0", "1.5", "week", "3651"])(
    "rejects %s as a number of days",
    (dailyTables) => {
      const { connector } = connectorFor({});
      const result = connector.validate({ apiKey: KEY, dailyTables });
      expect(Object.keys(result.errors ?? {})).toEqual(["dailyTables"]);
    },
  );
});

it("lists readable tables, folding daily tables into one entry each", async () => {
  const table = { schema: [ID], pages: [] };
  const { connector, requests } = connectorFor(
    {
      events_20260130: table,
      events_20260131: table,
      events_intraday_20260201: table,
      // Eight digits that are not a date stay an ordinary table.
      part_12345678: table,
      orders: table,
      orders_view: { ...table, type: "VIEW" },
    },
    { projectId: "data-project", dailyTables: "7" },
  );
  expect(await connector.connect()).toEqual([
    { id: "sales.events_*", name: "sales.events_* (last 7 days)" },
    {
      id: "sales.events_intraday_*",
      name: "sales.events_intraday_* (last 7 days)",
    },
    { id: "sales.part_12345678", name: "sales.part_12345678" },
    { id: "sales.orders", name: "sales.orders" },
  ]);
  expect(requests.at(-1)!.pathname).toContain("/projects/data-project/");
});

it("converts every BigQuery type without losing precision or nesting", async () => {
  const { connector } = connectorFor({
    everything: {
      schema: [
        ID,
        { name: "ratio", type: "FLOAT64" },
        { name: "price", type: "NUMERIC" },
        { name: "paid", type: "BOOLEAN" },
        { name: "at", type: "TIMESTAMP" },
        { name: "day", type: "DATE" },
        { name: "local", type: "DATETIME" },
        { name: "tags", type: "STRING", mode: "REPEATED" },
        {
          name: "params",
          type: "RECORD",
          mode: "REPEATED",
          fields: [
            { name: "key", type: "STRING" },
            {
              name: "value",
              type: "RECORD",
              fields: [
                { name: "string_value", type: "STRING" },
                { name: "int_value", type: "INTEGER" },
              ],
            },
          ],
        },
        { name: "__proto__", type: "STRING" },
      ],
      pages: [
        [
          [
            "9007199254740993",
            "1.5",
            "12345678901234567890.12",
            "true",
            "1769904000123456",
            "2026-02-01",
            "2026-02-01T08:30:00.250000",
            [{ v: "a" }, { v: "b" }],
            [{ v: cells(["page", { f: [{ v: null }, { v: "7" }] }]) }],
            "dropped",
          ],
          [null, null, null, null, null, null, null, [], [], null],
        ],
      ],
    },
  });
  const result = await connector.query("sales.everything", TABLE_ID);

  expect(result.fields.map(({ name, type }) => [name, type])).toEqual([
    ["id", "number"],
    ["ratio", "number"],
    ["price", "string"],
    ["paid", "boolean"],
    ["at", "date"],
    ["day", "date"],
    ["local", "date"],
    ["tags", "string"],
    ["params", "string"],
  ]);
  expect(rowsOf(result)).toEqual([
    {
      id: 9007199254740993n,
      ratio: 1.5,
      price: "12345678901234567890.12",
      paid: true,
      at: Date.UTC(2026, 1, 1, 0, 0, 0, 123),
      day: Date.UTC(2026, 1, 1),
      local: Date.UTC(2026, 1, 1, 8, 30, 0, 250),
      tags: '["a","b"]',
      params: '[{"key":"page","value":{"string_value":null,"int_value":7}}]',
    },
    {
      id: null,
      ratio: null,
      price: null,
      paid: null,
      at: null,
      day: null,
      local: null,
      tags: "[]",
      params: "[]",
    },
  ]);
});

describe("reading rows", () => {
  it("follows page tokens past short and empty pages, and never starts a query job", async () => {
    const { connector, requests } = connectorFor({
      orders: { schema: [ID], pages: [[["1"]], [], [["2"], ["3"]]] },
    });
    const batches = await streamed(
      connector.queryBatches("sales.orders", TABLE_ID),
    );
    expect(batches.flatMap(rowsOf).map(({ id }) => id)).toEqual([1n, 2n, 3n]);
    expect(requests.some(({ pathname }) => /queries|jobs/.test(pathname))).toBe(
      false,
    );
  });

  it("reads the newest daily tables, aligning columns by name", async () => {
    const { connector } = connectorFor(
      {
        events_20260129: { schema: [ID], pages: [[["1"]]] },
        events_20260130: {
          schema: [{ name: "retired", type: "STRING" }, ID],
          pages: [[["x", "2"]]],
        },
        events_20260131: {
          schema: [ID, { name: "added", type: "STRING" }],
          pages: [[["3", "new"]]],
        },
        // A separate export that shares the prefix.
        events_intraday_20260201: { schema: [ID], pages: [[["99"]]] },
      },
      { dailyTables: "2" },
    );
    const batches = await streamed(
      connector.queryBatches("sales.events_*", TABLE_ID),
    );
    expect(batches.flatMap(rowsOf)).toEqual([
      { id: 3n, added: "new" },
      { id: 2n, added: null },
    ]);
  });

  const record = (type: string): BigQueryField => ({
    name: "id",
    type: "RECORD",
    fields: [{ name: "value", type }],
  });
  it.each<[string, BigQueryField, BigQueryField]>([
    ["column", { name: "id", type: "STRING" }, ID],
    [
      "array element",
      { name: "id", type: "STRING", mode: "REPEATED" },
      { ...ID, mode: "REPEATED" },
    ],
    ["record field", record("STRING"), record("INTEGER")],
  ])("refuses a daily table whose %s changed type", async (_, older, newer) => {
    const { connector } = connectorFor({
      events_20260130: { schema: [older], pages: [[[null]]] },
      events_20260131: { schema: [newer], pages: [[[null]]] },
    });
    await expect(
      streamed(connector.queryBatches("sales.events_*", TABLE_ID)),
    ).rejects.toThrow("SOURCE_SCHEMA_CHANGED");
  });

  it("keeps the column order when a name looks like a number", async () => {
    const { connector } = connectorFor({
      sales: {
        schema: [
          { name: "label", type: "STRING" },
          { ...ID, name: "2026" },
        ],
        pages: [[["a", "1"]]],
      },
    });
    const result = await connector.query("sales.sales", TABLE_ID);
    const arrow = tableFromIPC(Buffer.from(result.arrowBuffer, "base64"));
    expect(arrow.schema.fields.map(({ name }) => name)).toEqual(
      result.fields.map(({ name }) => name),
    );
    expect(rowsOf(result)).toEqual([{ label: "a", 2026: 1n }]);
  });

  it("stops reading pages once a wide result passes its byte ceiling", async () => {
    const { connector, requests } = connectorFor({
      notes: {
        schema: [{ name: "text", type: "STRING" }],
        pages: Array.from({ length: 5 }, () => [["x".repeat(1_000)]]),
      },
    });
    await expect(
      connector.query("sales.notes", TABLE_ID, { maxBytes: 1_500 }),
    ).rejects.toThrow("SOURCE_RESULT_TOO_LARGE");
    expect(
      requests.filter(({ pathname }) => pathname.endsWith("/data")),
    ).toHaveLength(2);
  });

  it("publishes the columns of an empty table", async () => {
    const { connector } = connectorFor({
      orders: { schema: [ID], pages: [] },
    });
    const [batch, ...rest] = await streamed(
      connector.queryBatches("sales.orders", TABLE_ID),
    );
    expect(rest).toEqual([]);
    expect(batch).toMatchObject({ rowCount: 0, fields: [{ name: "id" }] });
  });

  it("splits a wide page to fit the batch limit without losing rows", async () => {
    const { connector } = connectorFor({
      notes: {
        schema: [{ name: "text", type: "STRING" }],
        pages: [Array.from({ length: 8 }, (_, i) => [`${i}`.repeat(10_000)])],
      },
    });
    const maxBatchBytes = 30_000;
    const batches = await streamed(
      connector.queryBatches("sales.notes", TABLE_ID, { maxBatchBytes }),
    );
    expect(
      batches.every(
        ({ arrowBuffer }) =>
          Buffer.byteLength(arrowBuffer, "base64") <= maxBatchBytes,
      ),
    ).toBe(true);
    expect(batches.flatMap(rowsOf).map(({ text }) => String(text)[0])).toEqual([
      ..."01234567",
    ]);
  });

  it("stops at the requested window and rejects a result over its row ceiling", async () => {
    const { connector, requests } = connectorFor({
      orders: { schema: [ID], pages: [[["1"], ["2"]], [["3"]]] },
    });
    const window = await connector.query("sales.orders", TABLE_ID, {
      pagination: { offset: 1, limit: 1 },
    });
    expect(rowsOf(window)).toEqual([{ id: 2n }]);
    expect(
      requests.filter(({ pathname }) => pathname.endsWith("/data")),
    ).toHaveLength(1);
    await expect(
      connector.query("sales.orders", TABLE_ID, { maxRows: 2 }),
    ).rejects.toThrow("SOURCE_RESULT_TOO_LARGE");
  });
});
