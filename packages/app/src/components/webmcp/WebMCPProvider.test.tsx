import { api } from "@dashframe/convex-backend/api";
import { render } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { describe, expect, it, vi } from "vite-plus/test";

const { mutationReferences } = vi.hoisted(() => ({
  mutationReferences: [] as unknown[],
}));

vi.mock("@/data/connector-catalog", () => ({
  useConnectorCatalog: () => ({ data: [] }),
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({
    query: vi
      .fn()
      .mockResolvedValue({ page: [], isDone: true, continueCursor: "" }),
  }),
  useMutation: (reference: unknown) => {
    mutationReferences.push(reference);
    return vi.fn();
  },
  useQuery_experimental: () => ({ status: "success", data: [] }),
  useQueries: (requests: Record<string, unknown>) =>
    Object.fromEntries(
      Object.keys(requests).map((name) => [
        name,
        { page: [], isDone: true, continueCursor: "" },
      ]),
    ),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouter: () => ({ buildLocation: vi.fn() }),
  useRouterState: () => "/",
}));

vi.mock("./highlight", () => ({
  useWebMCPHighlightController: () => ({ highlight: vi.fn() }),
}));

vi.mock("./webmcp", () => ({ useWebMCPTools: vi.fn() }));

import { WebMCPProvider } from "./WebMCPProvider";

describe("WebMCPProvider", () => {
  it("binds the tool mutation surface to drafting and asking for a review", () => {
    mutationReferences.length = 0;
    render(
      <WebMCPProvider>
        <div />
      </WebMCPProvider>,
    );
    expect(
      mutationReferences.map((reference) => getFunctionName(reference)),
    ).toEqual([
      getFunctionName(api.app.draftBatch),
      getFunctionName(api.columnReviews.request),
    ]);
  });
});
