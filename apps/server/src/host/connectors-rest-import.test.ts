import { expect, it, vi } from "vite-plus/test";
import type { HostContext } from "./context";
import { prepareRemoteDataTable } from "./connectors";

const { requestPublic } = vi.hoisted(() => ({ requestPublic: vi.fn() }));
vi.mock("@dashframe/connector-rest/src/public-request", () => ({
  requestPublic,
}));

it("holds a hosted import to the row limit its later fetches have", async () => {
  const records = Array.from({ length: 10_001 }, (_, id) => ({ id }));
  requestPublic.mockResolvedValue({
    status: 200,
    body: new TextEncoder().encode(JSON.stringify(records)),
  });
  const id = crypto.randomUUID(),
    dataSourceId = crypto.randomUUID();
  const context = (workspaceOwnerId?: string) =>
    ({
      principal: { kind: "user", userId: "owner" },
      workspaceOwnerId,
      metadata: {
        getDataTable: async () => ({ id, dataSourceId, table: "$" }),
        getDataSource: async () => ({
          id: dataSourceId,
          kind: "rest",
          config: { endpoint: "https://api.example.com/orders" },
        }),
        prepareRemoteDataTable: async ({ fields }: { fields: unknown }) =>
          fields,
      },
    }) as unknown as HostContext;

  await expect(
    prepareRemoteDataTable(context("owner"), { id }),
  ).rejects.toThrow("REST_TOO_LARGE");
  const local = await prepareRemoteDataTable(context(), { id });
  expect(local.fields).toHaveLength(1);
});
