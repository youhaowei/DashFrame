import { randomUUID } from "node:crypto";
import { tableFromIPC } from "apache-arrow";
import { describe, expect, it, vi } from "vite-plus/test";
import { makeRestConnector } from "./connector";
import type { RestRequest } from "./types";

const ENDPOINT = "https://api.example.com/v1/orders";
const TABLE = randomUUID();

type Answer = {
  json?: unknown;
  text?: string;
  status?: number;
  link?: string;
  location?: string;
};

/** A source whose addresses answer as given, and the addresses it asked for. */
function source(answers: Record<string, Answer>, endpoint = ENDPOINT) {
  const asked: string[] = [];
  const request: RestRequest = async (url) => {
    asked.push(url.href);
    const answer = answers[url.href];
    if (!answer) throw new Error(`Unexpected request: ${url.href}`);
    return {
      status: answer.status ?? 200,
      link: answer.link,
      location: answer.location,
      body: new TextEncoder().encode(
        answer.text ?? JSON.stringify(answer.json ?? null),
      ),
    };
  };
  return { asked, connector: makeRestConnector(request, { endpoint }) };
}

async function read(
  answers: Record<string, Answer>,
  resource = "$",
  options?: Parameters<ReturnType<typeof makeRestConnector>["query"]>[2],
) {
  const { asked, connector } = source(answers);
  const result = await connector.query(resource, TABLE, options);
  const arrow = tableFromIPC(Buffer.from(result.arrowBuffer, "base64"));
  return {
    asked,
    result,
    columns: result.fields.map((field) => [field.name, field.type]),
    names: arrow.schema.fields.map((field) => field.name),
    rows: arrow.toArray().map((row) => row.toJSON()),
  };
}

describe("validate", () => {
  const { connector } = source({});
  it.each([
    ["", /required/],
    ["api.example.com/orders", /https:\/\//],
    ["ftp://api.example.com/orders", /https:\/\//],
    ["https://169.254.169.254/latest/meta-data", /private network/],
    ["https://user:pass@api.example.com/", /plain text/],
    ["https://api.example.com/?api_key=abc", /plain text/],
    ["https://api.example.com/?access_token=abc", /plain text/],
  ])("refuses %s", (endpoint, message) => {
    expect(connector.validate({ endpoint }).errors?.endpoint).toMatch(message);
  });

  it("accepts a public address with ordinary parameters", () => {
    expect(
      connector.validate({ endpoint: `${ENDPOINT}?limit=10&keyword=a` }).valid,
    ).toBe(true);
  });
});

describe("connect", () => {
  it("offers each list of records, wherever it sits", async () => {
    const { connector } = source({
      [ENDPOINT]: {
        json: {
          count: 2,
          tags: ["a", "b"],
          data: {
            "a/b": [{ id: 1, at: { city: "Oslo" }, x: 1, y: 2, z: 3 }],
            users: [{ name: "Ada" }],
          },
        },
      },
    });
    expect(await connector.connect()).toEqual([
      {
        id: "$/data/a~1b",
        name: "data.a/b",
        description: "id, at.city, x, y, and 1 more",
      },
      { id: "$/data/users", name: "data.users", description: "name" },
    ]);
  });

  it("names a lone list after the address", async () => {
    const { connector } = source({
      [ENDPOINT]: { json: { results: [{ id: 1 }] } },
    });
    expect((await connector.connect())[0]?.name).toBe("orders");
  });

  it.each<[string, Answer, string]>([
    ["no list", { json: { ok: true } }, "REST_NO_RECORDS"],
    ["only plain values", { json: [1, 2] }, "REST_NO_RECORDS"],
    ["a web page", { text: "<html>" }, "REST_NOT_JSON"],
    ["a locked address", { status: 401 }, "REST_SIGN_IN_REQUIRED"],
    ["a server error", { status: 500 }, "REST_ERROR_RESPONSE"],
    [
      "a redirect to plain http",
      { status: 302, location: "http://api.example.com/v1/orders" },
      "REST_ERROR_RESPONSE",
    ],
  ])("reports %s", async (_, answer, code) => {
    const { connector } = source({ [ENDPOINT]: answer });
    await expect(connector.connect()).rejects.toThrow(code);
  });
});

describe("query", () => {
  it("types columns from every record and keeps values that disagree", async () => {
    const { columns, names, rows } = await read({
      [ENDPOINT]: {
        json: [
          { id: 1, zip: "02139", code: 7, closed: "", at: null, tags: [1, 2] },
          {
            id: 2,
            zip: "10001",
            code: "A7",
            closed: "2026-01-05",
            at: { city: "Oslo" },
            tags: [],
            constructor: "x",
            stats: { 2026: 5 },
          },
          { id: 3, 2027: true },
        ],
      },
    });
    expect(columns).toEqual([
      ["id", "number"],
      ["zip", "string"],
      ["code", "string"],
      ["closed", "date"],
      ["tags", "string"],
      ["at.city", "string"],
      ["constructor", "string"],
      ["stats.2026", "number"],
      ["2027", "boolean"],
    ]);
    // Arrow must list them in the same order, or the import is refused.
    expect(names).toEqual(columns.map(([name]) => name));
    expect(rows[0]).toMatchObject({
      id: 1,
      zip: "02139",
      code: "7",
      closed: null,
      tags: "[1,2]",
      "at.city": null,
      constructor: null,
    });
  });

  it.each<[string, Record<string, Answer>, string]>([
    [
      "a Link header",
      {
        [ENDPOINT]: {
          json: [{ id: 1 }],
          link: `<${ENDPOINT}?p=0>; rel="prev", <${ENDPOINT}?ids=2,3>; rel="next"`,
        },
        [`${ENDPOINT}?ids=2,3`]: {
          json: [{ id: 2 }],
          link: `<${ENDPOINT}?p=9>; rel=nextpage`,
        },
      },
      "$",
    ],
    [
      "a link in the response, written with http by a server behind a proxy",
      {
        [ENDPOINT]: {
          json: {
            next: "http://api.example.com/v1/orders?p=2",
            results: [{ id: 1 }],
          },
        },
        [`${ENDPOINT}?p=2`]: { json: { next: null, results: [{ id: 2 }] } },
      },
      "$/results",
    ],
    [
      "a link beside a nested list, and stops when pages loop",
      {
        [ENDPOINT]: {
          json: { data: { items: [{ id: 1 }], links: { next: "?p=2" } } },
        },
        [`${ENDPOINT}?p=2`]: {
          json: { data: { items: [{ id: 2 }], links: { next: "?p=2" } } },
        },
      },
      "$/data/items",
    ],
    [
      "a link relative to the current page, whose last page omits the list",
      {
        [ENDPOINT]: {
          json: { next: "./orders?p=2", results: [{ id: 1 }] },
        },
        [`${ENDPOINT}?p=2`]: {
          json: { next: "../v1/orders?p=3", results: [{ id: 2 }] },
        },
        [`${ENDPOINT}?p=3`]: { json: { next: null } },
      },
      "$/results",
    ],
    [
      "links back to where the first address redirected",
      {
        [ENDPOINT]: { status: 302, location: "?p=1" },
        [`${ENDPOINT}?p=1`]: {
          json: [{ id: 1 }],
          link: `<?p=2>; rel="next"`,
        },
        [`${ENDPOINT}?p=2`]: {
          json: [{ id: 2 }],
          link: `<?p=1>; rel="next"`,
        },
      },
      "$",
    ],
  ])("follows %s", async (_, answers, resource) => {
    const { asked, rows } = await read(answers, resource);
    expect(rows.map((row) => row.id)).toEqual([1, 2]);
    expect(asked).toEqual(Object.keys(answers));
  });

  it.each([[{ "a.b": 1, a: { b: 2 } }], [{ a: { b: 2 }, "a.b": 1 }]])(
    "lists but refuses two values for one column: %j",
    async (record) => {
      const { connector } = source({ [ENDPOINT]: { json: [record] } });
      expect((await connector.connect())[0]?.description).toBe("a.b");
      await expect(read({ [ENDPOINT]: { json: [record] } })).rejects.toThrow(
        "REST_COLUMN_CLASH",
      );
    },
  );

  it("does not mistake a cursor for an address", async () => {
    const { asked } = await read(
      { [ENDPOINT]: { json: { next: "abc123", results: [{ id: 1 }] } } },
      "$/results",
    );
    expect(asked).toEqual([ENDPOINT]);
  });

  it("fails instead of returning a partial list", async () => {
    let page = 0;
    const endless = makeRestConnector(
      async () => ({
        status: 200,
        link: `<?p=${++page}>; rel="next"`,
        body: new TextEncoder().encode('[{"id":1}]'),
      }),
      { endpoint: ENDPOINT },
    );
    await expect(endless.query("$", TABLE)).rejects.toThrow("REST_TOO_LARGE");
    await expect(
      read({ [ENDPOINT]: { json: [{ id: 1 }, { id: 2 }] } }, "$", {
        maxRows: 1,
      }),
    ).rejects.toThrow("REST_TOO_LARGE");
  });

  it("gives every page the size budget the earlier ones left", async () => {
    const budgets: number[] = [];
    const body = new TextEncoder().encode('[{"id":1}]');
    const connector = makeRestConnector(
      async (_, { maxBytes }) => {
        budgets.push(maxBytes);
        return {
          status: 200,
          link: budgets.length === 1 ? '<?p=2>; rel="next"' : undefined,
          body,
        };
      },
      { endpoint: ENDPOINT },
    );
    await connector.query("$", TABLE);
    expect(budgets[0]! - budgets[1]!).toBe(body.byteLength);
  });

  it("stops for a caller that went away", async () => {
    const request = vi.fn<RestRequest>();
    const connector = makeRestConnector(request, { endpoint: ENDPOINT });
    await expect(
      connector.query("$", TABLE, {
        signal: AbortSignal.abort(new Error("gone")),
      }),
    ).rejects.toThrow("gone");
    expect(request).not.toHaveBeenCalled();
  });
});

describe("refresh against saved columns", () => {
  const imported = () =>
    read({ [ENDPOINT]: { json: [{ id: 1, note: null, n: 5 }] } });

  it("keeps the saved columns when keys move, appear or fill in", async () => {
    const { result } = await imported();
    const { result: refreshed, rows } = await read(
      { [ENDPOINT]: { json: [{ added: true, n: null, note: 3, id: 2 }] } },
      "$",
      { fields: result.fields },
    );
    expect(refreshed.fieldIds).toEqual(result.fieldIds);
    expect(rows).toEqual([{ id: 2, note: "3", n: null }]);
  });

  it("accepts a list that is now empty", async () => {
    const { result } = await imported();
    const { rows, columns } = await read({ [ENDPOINT]: { json: [] } }, "$", {
      fields: result.fields,
    });
    expect(rows).toEqual([]);
    expect(columns.map(([name]) => name)).toEqual(["id", "note", "n"]);
  });

  it("does not take a missing list for an empty one", async () => {
    const { result } = await read(
      { [ENDPOINT]: { json: { results: [{ id: 1 }] } } },
      "$/results",
    );
    await expect(
      read({ [ENDPOINT]: { json: { message: "try later" } } }, "$/results", {
        fields: result.fields,
      }),
    ).rejects.toThrow("REST_NO_RECORDS");
  });

  it.each([
    ["vanished", [{ id: 2, note: "" }]],
    ["changed type", [{ id: 2, note: "", n: "many" }]],
  ])("reports a column that %s", async (_, json) => {
    const { result } = await imported();
    await expect(
      read({ [ENDPOINT]: { json } }, "$", { fields: result.fields }),
    ).rejects.toThrow("SOURCE_SCHEMA_CHANGED");
  });
});
