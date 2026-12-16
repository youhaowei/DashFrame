import {
  nativeQueryMocks,
  nativeMutationMock,
  hostQueryMock,
  hostMutationMock,
} from "@/test/native-query-fixture";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { mockUseQuery, mockRemoveDataFrame, mockUpdateDataFrameEntry } =
  vi.hoisted(() => ({
    mockUseQuery: vi.fn(),
    mockRemoveDataFrame: vi.fn(),
    mockUpdateDataFrameEntry: vi.fn(),
  }));

vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  ...nativeQueryMocks((ref: { _path: string }) => mockUseQuery(ref)),
  useMutation: nativeMutationMock((ref: { _path: string }) => {
    if (ref._path === "updateDataFrameEntry") {
      return { mutateAsync: mockUpdateDataFrameEntry };
    }
    throw new Error(`Unexpected mutation: ${ref._path}`);
  }),
}));
vi.mock("@/data/host", () => ({
  useHostQuery: hostQueryMock((ref: { _path: string }) => mockUseQuery(ref)),
  useHostMutation: hostMutationMock(() => ({ mutateAsync: vi.fn() })),
}));

vi.mock("@/lib/data-access/data-frames", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/data-access/data-frames")>()),
  removeDataFrame: mockRemoveDataFrame,
}));

vi.mock("@/hooks/useNow", () => ({
  useNow: () => 1_000_000,
}));

import { ConfirmDialog } from "@/components/confirm-dialog";
import { useConfirmDialogStore } from "@/lib/stores";
import DataFramesPage from "./page";

type FrameOverrides = Record<string, unknown>;

function makeFrame(overrides: FrameOverrides = {}) {
  return {
    id: "frame-1",
    name: "Sales data",
    storage: { type: "indexeddb", key: "sales" },
    fieldIds: [],
    createdAt: 1_000,
    sourceId: "source-1",
    definitionId: "table-1",
    rowCount: 100,
    columnCount: 4,
    lastRefreshedAt: 940_000,
    ...overrides,
  };
}

function configureQueries({
  dataFrames = [makeFrame()],
  dataSources = [{ id: "source-1", name: "Warehouse" }],
  dataTables = [{ id: "table-1", name: "Orders" }],
  insights = [],
}: {
  dataFrames?: FrameOverrides[];
  dataSources?: Array<{ id: string; name: string }>;
  dataTables?: Array<{ id: string; name: string }>;
  insights?: Array<Record<string, unknown>>;
} = {}) {
  mockUseQuery.mockImplementation((ref: { _path: string }) => {
    if (ref._path === "listDataFrames") {
      return { data: dataFrames, isLoading: false };
    }
    if (ref._path === "listDataSources") {
      return { data: dataSources, isLoading: false };
    }
    if (ref._path === "listDataTables") {
      return { data: dataTables, isLoading: false };
    }
    if (ref._path === "listInsights") {
      return { data: insights, isLoading: false };
    }
    throw new Error(`Unexpected query: ${ref._path}`);
  });
}

async function openFrameMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "More options" }));
}

/** Each row's Source cell, e.g. "Warehouse / Orders". */
function provenanceLines() {
  return [...document.querySelectorAll('[data-slot="frame-source"]')].map(
    (cell) => cell.textContent ?? "",
  );
}

function frameNames() {
  return [...document.querySelectorAll('[data-slot="frame-name"]')].map(
    (cell) => cell.textContent ?? "",
  );
}

function frameNamesInDocument(names: string[]) {
  const bodyText = document.body.textContent ?? "";
  return [...names].sort(
    (left, right) => bodyText.indexOf(left) - bodyText.indexOf(right),
  );
}

describe("DataFramesPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useConfirmDialogStore.getState().close();
    mockRemoveDataFrame.mockResolvedValue(undefined);
    mockUpdateDataFrameEntry.mockResolvedValue(undefined);
    configureQueries();
  });

  it("sorts by name and created time in both directions", async () => {
    const names = ["Gamma", "Alpha", "Beta"];
    configureQueries({
      dataFrames: [
        makeFrame({ id: "frame-gamma", name: "Gamma", createdAt: 1_000 }),
        makeFrame({ id: "frame-alpha", name: "Alpha", createdAt: 3_000 }),
        makeFrame({ id: "frame-beta", name: "Beta", createdAt: 4_000 }),
      ],
    });
    const user = userEvent.setup();
    render(<DataFramesPage />);

    const sort = screen.getByRole("combobox", { name: "Sort data frames" });
    expect(frameNamesInDocument(names)).toEqual(["Alpha", "Beta", "Gamma"]);

    await user.click(sort);
    await user.click(await screen.findByRole("option", { name: "Name (Z–A)" }));
    expect(frameNamesInDocument(names)).toEqual(["Gamma", "Beta", "Alpha"]);
    await waitFor(() =>
      expect(screen.queryByRole("option", { name: "Name (Z–A)" })).toBeNull(),
    );

    await user.click(
      screen.getByRole("combobox", { name: "Sort data frames" }),
    );
    await user.click(
      await screen.findByRole("option", { name: "Created (oldest)" }),
    );
    expect(frameNamesInDocument(names)).toEqual(["Gamma", "Alpha", "Beta"]);
    await waitFor(() =>
      expect(
        screen.queryByRole("option", { name: "Created (oldest)" }),
      ).toBeNull(),
    );

    await user.click(
      screen.getByRole("combobox", { name: "Sort data frames" }),
    );
    await user.click(
      await screen.findByRole("option", { name: "Created (newest)" }),
    );
    expect(frameNamesInDocument(names)).toEqual(["Beta", "Alpha", "Gamma"]);
  });

  it("names an insight's saved result after the insight and what it reads", () => {
    const insightId = "9ee70e6d-9d21-4837-8718-ba422f5752a5";
    const goneId = "0b1c2d3e-0000-4000-8000-000000000000";
    configureQueries({
      dataFrames: [
        makeFrame({
          id: "frame-insight",
          name: `Insight ${insightId}`,
          insightId,
          currentInsightResult: true,
          sourceId: undefined,
          definitionId: undefined,
        }),
        makeFrame({
          id: "frame-renamed",
          name: "Kept name",
          insightId,
          currentInsightResult: true,
          sourceId: undefined,
          definitionId: undefined,
        }),
        makeFrame({
          id: "frame-orphan",
          name: `Insight ${goneId}`,
          insightId: goneId,
          sourceId: undefined,
          definitionId: undefined,
        }),
      ],
      insights: [
        {
          id: insightId,
          name: "Revenue by region",
          source: { sourceType: "dataTable", sourceId: "table-1" },
          selectedFields: [],
          metrics: [
            { id: "m1", name: "Revenue" },
            { id: "m2", name: "Orders" },
          ],
          filters: [{ field: "region", operator: "eq" }],
          createdAt: 1,
        },
      ],
    });
    render(<DataFramesPage />);

    const text = document.body.textContent ?? "";
    expect(text).not.toContain(`Insight ${insightId}`);
    screen.getByText("Revenue by region");
    screen.getByText("Kept name");
    screen.getByText("Result of a deleted insight");
    expect(provenanceLines()).toEqual([
      // Sorted by name: Kept name, Result of a deleted insight, Revenue by region.
      "Insight · Orders",
      "Deleted insight",
      "Insight · Orders",
    ]);
    // The narrow-screen copy must stay readable by screen readers.
    const folded = [
      ...document.querySelectorAll('[data-slot="frame-source-folded"]'),
    ];
    expect(folded.map((el) => el.textContent)).toEqual(provenanceLines());
    for (const el of folded) expect(el.getAttribute("aria-hidden")).toBeNull();
  });

  it("labels an insight's earlier result as such, not with its current definition", () => {
    const insightId = "9ee70e6d-9d21-4837-8718-ba422f5752a5";
    configureQueries({
      dataFrames: [
        makeFrame({
          id: "frame-earlier",
          name: `Insight ${insightId}`,
          insightId,
          currentInsightResult: false,
          sourceId: undefined,
          definitionId: undefined,
        }),
      ],
      insights: [
        {
          id: insightId,
          name: "Revenue by region",
          source: { sourceType: "dataTable", sourceId: "table-1" },
          selectedFields: [],
          metrics: [{ id: "m1", name: "Revenue" }],
          createdAt: 1,
        },
      ],
    });
    render(<DataFramesPage />);

    screen.getByText("Revenue by region (previous result)");
    expect(provenanceLines()).toEqual(["Previous result · Revenue by region"]);
    expect(document.body.textContent).not.toContain("Orders");
  });

  it("describes a legacy insight's result without metrics or a source", () => {
    const insightId = "9ee70e6d-9d21-4837-8718-ba422f5752a5";
    configureQueries({
      dataFrames: [
        makeFrame({
          id: "frame-legacy",
          name: `Insight ${insightId}`,
          insightId,
          currentInsightResult: true,
          sourceId: undefined,
          definitionId: undefined,
        }),
      ],
      insights: [
        {
          id: insightId,
          name: "Old question",
          metrics: null,
          filters: null,
          createdAt: 1,
        },
      ],
    });
    render(<DataFramesPage />);

    expect(provenanceLines()).toEqual(["Insight"]);
  });

  it("does not attribute a newly edited insight definition to an older refreshed frame", () => {
    const insightId = "9ee70e6d-9d21-4837-8718-ba422f5752a5";
    configureQueries({
      dataFrames: [
        makeFrame({
          id: "frame-stale",
          name: `Insight ${insightId}`,
          insightId,
          currentInsightResult: true,
          createdAt: 100,
          lastRefreshedAt: 200,
          sourceId: undefined,
          definitionId: undefined,
        }),
      ],
      insights: [
        {
          id: insightId,
          name: "Revenue by region",
          source: { sourceType: "dataTable", sourceId: "table-1" },
          selectedFields: [],
          metrics: [{ id: "m1", name: "Revenue" }],
          createdAt: 50,
          updatedAt: 300,
        },
      ],
    });
    render(<DataFramesPage />);

    expect(provenanceLines()).toEqual(["Insight · Revenue by region (edited)"]);
    expect(document.body.textContent).not.toContain("Orders");
  });

  it("hides live fetches until asked, and counts them", async () => {
    configureQueries({
      dataFrames: [
        makeFrame(),
        makeFrame({
          id: "frame-live",
          name: "Live fetch",
          sourceId: undefined,
          definitionId: undefined,
          analysis: {
            lifecycle: { kind: "serverSession" },
            provenance: { connectorKind: "notion", bindingVersion: "v1" },
          },
        }),
        // Written by an older host, before frames carried a lifecycle.
        makeFrame({
          id: "frame-legacy-live",
          name: "Live fetch",
          sourceId: undefined,
          definitionId: undefined,
        }),
      ],
    });
    const user = userEvent.setup();
    render(<DataFramesPage />);

    expect(frameNames()).toEqual(["Sales data"]);
    expect(provenanceLines()).toEqual(["Warehouse / Orders"]);
    const toggle = screen.getByRole("button", { name: "Show live fetches 2" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");

    await user.click(toggle);
    expect(frameNames()).toEqual(["Live fetch", "Live fetch", "Sales data"]);
    expect(provenanceLines()).toEqual([
      "Notion",
      "Live fetch",
      "Warehouse / Orders",
    ]);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
  });

  it("does not overwrite a derived display name when Save is clicked without changes", async () => {
    const insightId = "9ee70e6d-9d21-4837-8718-ba422f5752a5";
    configureQueries({
      dataFrames: [
        makeFrame({
          id: "frame-earlier",
          name: `Insight ${insightId}`,
          insightId,
          currentInsightResult: false,
          sourceId: undefined,
          definitionId: undefined,
        }),
      ],
      insights: [
        {
          id: insightId,
          name: "Revenue by region",
          source: { sourceType: "dataTable", sourceId: "table-1" },
          selectedFields: [],
          metrics: [{ id: "m1", name: "Revenue" }],
          createdAt: 1,
        },
      ],
    });
    const user = userEvent.setup();
    render(<DataFramesPage />);

    await openFrameMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(mockUpdateDataFrameEntry).not.toHaveBeenCalled();
  });

  it("renames a data frame from its card menu", async () => {
    const user = userEvent.setup();
    render(<DataFramesPage />);

    await openFrameMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Renamed sales");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(mockUpdateDataFrameEntry).toHaveBeenCalledWith({
        id: "frame-1",
        updates: { name: "Renamed sales" },
      }),
    );
  });

  it("does not remove a data frame after cancellation, but removes it after confirmation", async () => {
    const user = userEvent.setup();
    render(
      <>
        <DataFramesPage />
        <ConfirmDialog />
      </>,
    );

    await openFrameMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));

    expect(screen.getByRole("alertdialog").textContent).toContain(
      'Are you sure you want to delete "Sales data"? Data tables that reference it may remain and stop working; dependent insights and visualizations may also stop working. This action cannot be undone.',
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mockRemoveDataFrame).not.toHaveBeenCalled();

    await openFrameMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(mockRemoveDataFrame).toHaveBeenCalledWith("frame-1"),
    );
  });
});
