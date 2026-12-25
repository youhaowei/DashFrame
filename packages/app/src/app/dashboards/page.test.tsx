import {
  nativeQueryMocks,
  nativeMutationMock,
  hostQueryMock,
  hostMutationMock,
} from "@/test/native-query-fixture";
/**
 * Tests for the DashboardsPage create-dashboard handler.
 *
 * Contract: when the create mutation rejects, navigation must NOT occur and
 * the user must see an error toast. The dialog must remain open.
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

// ---------------------------------------------------------------------------
// Hoisted mocks (vi.mock hoisting requires these to be declared with vi.hoisted)
// ---------------------------------------------------------------------------

const { mockCommit, mockUseQuery } = vi.hoisted(() => ({
  mockCommit: vi.fn(),
  mockUseQuery: vi.fn(),
}));

// Partial-mock the WyStack client: keep `createApi` real (so `api` builds real
// refs) and replace the hooks.
vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  ...nativeQueryMocks((ref: { _path: string }) => mockUseQuery(ref)),
  useMutation: nativeMutationMock(() => ({ mutateAsync: mockCommit })),
}));
vi.mock("@/data/host", () => ({
  useHostQuery: hostQueryMock((ref) => mockUseQuery(ref)),
  useHostMutation: hostMutationMock(() => ({ mutateAsync: mockCommit })),
}));

const { mockNavigate } = vi.hoisted(() => {
  const navigate = vi.fn();
  return { mockNavigate: navigate };
});

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mockNavigate,
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));

const { mockShowError } = vi.hoisted(() => {
  const showError = vi.fn();
  return { mockShowError: showError };
});

const { mockStoreFileTable } = vi.hoisted(() => ({
  mockStoreFileTable: vi.fn(),
}));

vi.mock("@/lib/local-csv-handler", () => ({
  handleFileConnectorResult: mockStoreFileTable,
}));

vi.mock("@/lib/stores", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/stores")>()),
  useToastStore: () => ({ showError: mockShowError }),
}));

// ---------------------------------------------------------------------------
// Import the component after mocks are set up
// ---------------------------------------------------------------------------

import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  clearConnectorRegistry,
  registerConnector,
} from "@/lib/connectors/registry";
import type { AnyConnector } from "@dashframe/engine";
import { useConfirmDialogStore } from "@/lib/stores";
import { useShellStore } from "@/lib/stores/shell-store";
import DashboardsPage from "./page";

// The view choice persists across tests through the shared store; each test
// starts from the default grid.
beforeEach(() => {
  useShellStore.setState({ collectionViews: {} });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function openCreateDialog() {
  fireEvent.click(screen.getByRole("button", { name: /new dashboard/i }));
}

function typeName(name: string) {
  const input = screen.getByPlaceholderText(/sales overview/i);
  fireEvent.change(input, { target: { value: name } });
}

async function submitCreate() {
  fireEvent.click(screen.getByRole("button", { name: /^create$/i }));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("DashboardsPage – handleCreate failure paths", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useConfirmDialogStore.getState().close();
    mockUseQuery.mockReturnValue({ data: [], isLoading: false });
  });

  it("shows error toast and does NOT navigate when createDashboard rejects", async () => {
    mockCommit.mockRejectedValue(new Error("network error"));

    render(<DashboardsPage />);
    openCreateDialog();
    typeName("My Board");
    await act(async () => {
      await submitCreate();
    });

    await waitFor(() => {
      expect(mockShowError).toHaveBeenCalledTimes(1);
    });
    expect(mockNavigate).not.toHaveBeenCalled();

    // Dialog remains open — getByPlaceholderText throws if the element is absent
    screen.getByPlaceholderText(/sales overview/i);
  });
});

describe("DashboardsPage – delete confirmation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useConfirmDialogStore.getState().close();
    mockUseQuery.mockReturnValue({ data: [], isLoading: false });
  });

  it("does not remove a dashboard after cancellation, but removes it after confirmation", async () => {
    const user = userEvent.setup();
    mockUseQuery.mockReturnValue({
      data: [
        {
          id: "dashboard-1",
          name: "Quarterly plan",
          items: [],
          createdAt: 0,
          updatedAt: 0,
        },
      ],
      isLoading: false,
    });
    mockCommit.mockResolvedValue({ results: [] });

    render(
      <>
        <DashboardsPage />
        <ConfirmDialog />
      </>,
    );
    await user.click(screen.getByRole("button", { name: "More options" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));

    const dialog = screen.getByRole("alertdialog", {
      name: "Delete dashboard",
    });
    expect(dialog.textContent).toContain(
      'Are you sure you want to delete "Quarterly plan"? This action cannot be undone.',
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mockCommit).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "More options" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(mockCommit).toHaveBeenCalledWith({
        commands: [{ path: "deleteNode", args: { id: "dashboard-1" } }],
      }),
    );
  });

  it("counts live charts once each, however often they are placed", () => {
    mockUseQuery.mockImplementation((ref: { _path: string }) => {
      if (ref._path === "listDashboards") {
        return {
          data: [
            {
              id: "dashboard-1",
              name: "Quarterly plan",
              items: [
                { type: "visualization", visualizationId: "view-1" },
                { type: "visualization", visualizationId: "view-1" },
                { type: "visualization", visualizationId: "view-2" },
              ],
              createdAt: 0,
              updatedAt: 0,
            },
          ],
          isLoading: false,
        };
      }
      if (ref._path === "listVisualizations") {
        return {
          data: [
            { id: "view-1", insightId: "question-1" },
            { id: "view-2", insightId: "question-2" },
          ],
          isLoading: false,
        };
      }
      if (ref._path === "listInsights") {
        return {
          data: [{ id: "question-1" }, { id: "question-2" }],
          isLoading: false,
        };
      }
      return { data: [], isLoading: false };
    });

    render(<DashboardsPage />);

    expect(
      screen.getByRole("link", {
        name: /Quarterly plan 2 charts/,
      }),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Questions" })).toBeNull();
  });

  it("does not present false zero counts when report contents fail to load", () => {
    mockUseQuery.mockImplementation((ref: { _path: string }) => {
      if (ref._path === "listDashboards") {
        return {
          data: [
            {
              id: "dashboard-1",
              name: "Quarterly plan",
              items: [{ type: "visualization", visualizationId: "view-1" }],
              createdAt: 0,
              updatedAt: 0,
            },
          ],
          isLoading: false,
        };
      }
      if (ref._path === "listVisualizations") {
        return { isError: true, error: new Error("offline") };
      }
      return { data: [], isLoading: false };
    });

    render(<DashboardsPage />);

    screen.getByRole("heading", { name: "Couldn't load dashboards" });
    expect(screen.queryByText(/Empty/)).toBeNull();
    expect(screen.queryByText("Quarterly plan")).toBeNull();
  });

  it("counts charts on a text-only report instead of calling it empty", () => {
    mockUseQuery.mockImplementation((ref: { _path: string }) =>
      ref._path === "listDashboards"
        ? {
            data: [
              {
                id: "dashboard-1",
                name: "Release notes",
                items: [{ id: "note", type: "markdown", content: "Hi" }],
                createdAt: 0,
                updatedAt: 0,
              },
              {
                id: "dashboard-2",
                name: "Blank page",
                items: [],
                createdAt: 0,
                updatedAt: 0,
              },
            ],
            isLoading: false,
          }
        : { data: [], isLoading: false },
    );

    render(<DashboardsPage />);

    screen.getByRole("link", { name: /Release notes 0 charts/ });
    screen.getByRole("link", { name: /Blank page Empty/ });
  });

  it("shows a nonblocking notice when attention status cannot be determined", () => {
    let insightsFailed = true;
    mockUseQuery.mockImplementation((ref: { _path: string }) => {
      if (ref._path === "listDashboards") {
        return {
          data: [
            {
              id: "dashboard-1",
              name: "Quarterly plan",
              items: [],
              createdAt: 0,
              updatedAt: 0,
            },
          ],
          isLoading: false,
        };
      }
      if (ref._path === "listInsights" && insightsFailed) {
        return { isError: true, error: new Error("insights failed") };
      }
      return { data: [], isLoading: false };
    });

    const { rerender } = render(<DashboardsPage />);

    // Report browsing stays available while pending-draft status is incomplete.
    screen.getByRole("link", { name: /Quarterly plan/ });
    expect(screen.getByRole("status").textContent).toMatch(
      /Pending draft status is unavailable/,
    );

    insightsFailed = false;
    rerender(<DashboardsPage />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("DashboardsPage – list view", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function report(id: string, name: string, updatedAt: number) {
    return { id, name, items: [], createdAt: 0, updatedAt };
  }

  it("groups reports by recency and remembers the list choice", () => {
    const now = Date.now();
    mockUseQuery.mockImplementation((ref: { _path: string }) =>
      ref._path === "listDashboards"
        ? {
            data: [
              report("old", "Last year", now - 60 * 24 * 60 * 60 * 1000),
              report("new", "This morning", now),
            ],
            isLoading: false,
          }
        : { data: [], isLoading: false },
    );

    render(<DashboardsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "List view" }));

    expect(useShellStore.getState().collectionViews.report).toBe("list");
    screen.getByRole("button", { name: "Today 1" });
    screen.getByRole("button", { name: "Earlier 1" });
    const rows = screen.getAllByRole("heading", { level: 3 });
    expect(rows.map((row) => row.textContent)).toEqual([
      "This morning",
      "Last year",
    ]);
  });
});

describe("DashboardsPage – empty state", () => {
  const NOW = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  const REPORT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

  function mockProject({
    insights = [],
    visualizations = [],
    dataSources = [{ id: "source-1", type: "csv" }],
    failing = [],
    pending = [],
    canManageCredentials = false,
  }: {
    insights?: unknown[];
    visualizations?: unknown[];
    dataSources?: unknown[];
    canManageCredentials?: boolean;
    /** Query paths that fail independently. */
    failing?: string[];
    /** Query paths still loading. */
    pending?: string[];
  }) {
    mockUseQuery.mockImplementation((ref: { _path: string }) => {
      if (failing.includes(ref._path)) {
        return { isError: true, error: new Error(`${ref._path} failed`) };
      }
      if (pending.includes(ref._path)) return { isLoading: true };
      if (ref._path === "getAccessCapabilities")
        return { data: { canManageCredentials }, isLoading: false };
      const data: Record<string, unknown[]> = {
        listDashboards: [],
        listVisualizations: visualizations,
        listInsights: insights,
        listDataTables: [
          { id: "table-1", name: "sales_data", dataSourceId: "source-1" },
        ],
        listDataSources: dataSources,
      };
      return { data: data[ref._path] ?? [], isLoading: false };
    });
  }

  function question(id: string, name: string, updatedAt: number) {
    return {
      id,
      name,
      source: { sourceType: "dataTable", sourceId: "table-1" },
      createdAt: updatedAt - DAY,
      updatedAt,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(crypto, "randomUUID").mockReturnValue(REPORT_ID);
    mockCommit.mockResolvedValue({ results: [] });
  });

  it("starts a report from a recent question that is on no report", async () => {
    const user = userEvent.setup();
    mockProject({
      insights: [
        question("q-recent", "Revenue by region", NOW - DAY),
        question("q-old", "Last year's churn", NOW - 60 * DAY),
        question("q-unsaved", "Scratch question", NOW),
      ],
      visualizations: [
        { id: "view-early", insightId: "q-recent", createdAt: NOW - 3 * DAY },
        { id: "view-latest", insightId: "q-recent", createdAt: NOW - DAY },
        { id: "view-old", insightId: "q-old", createdAt: NOW - 60 * DAY },
      ],
    });

    render(<DashboardsPage />);

    screen.getByRole("heading", { name: "No dashboards yet" });
    const card = screen
      .getByRole("heading", { name: "Revenue by region" })
      .closest("article")!;
    expect(card.textContent).toContain("sales_data");
    // Stale questions and questions with no saved view are not offered.
    expect(screen.queryByText("Last year's churn")).toBeNull();
    expect(screen.queryByText("Scratch question")).toBeNull();

    await user.click(
      within(card).getByRole("button", { name: "Start dashboard" }),
    );

    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith({
        to: `/dashboards/${REPORT_ID}`,
      }),
    );
    expect(mockCommit).toHaveBeenCalledWith({
      commands: [
        {
          path: "createDashboardCmd",
          args: { id: REPORT_ID, name: "Untitled dashboard" },
        },
        {
          path: "addDashboardItemCmd",
          args: {
            dashboardId: REPORT_ID,
            item: expect.objectContaining({
              type: "visualization",
              visualizationId: "view-latest",
            }),
          },
        },
      ],
    });
  });

  it("offers one create action when no question is ready to place", async () => {
    const user = userEvent.setup();
    mockProject({});

    render(<DashboardsPage />);

    screen.getByRole("heading", { name: "No dashboards yet" });
    expect(
      screen.queryByRole("button", { name: "Start dashboard" }),
    ).toBeNull();
    expect(screen.queryByRole("link", { name: /connect data/ })).toBeNull();
    // An empty question list is not a load failure.
    expect(screen.queryByRole("alert")).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "Create your first dashboard" }),
    );
    // The project has data, so the report opens without its chart picker.
    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith({
        to: `/dashboards/${REPORT_ID}`,
      }),
    );
    expect(mockCommit).toHaveBeenCalledWith({
      commands: [
        {
          path: "createDashboardCmd",
          args: { id: REPORT_ID, name: "Untitled dashboard" },
        },
      ],
    });
  });

  it("says when recent questions could not load instead of claiming none", () => {
    // No data sources either, but unknown questions are not zero questions:
    // the project is not welcomed as new.
    mockProject({ dataSources: [], failing: ["listInsights"] });

    render(<DashboardsPage />);

    expect(
      screen.queryByRole("heading", { name: "Welcome to DashFrame" }),
    ).toBeNull();

    expect(screen.getByRole("alert").textContent).toMatch(
      /Couldn't load your recent insights/,
    );
    // The report itself does not depend on questions, so creating stays open.
    screen.getByRole("button", { name: "Create your first dashboard" });
  });

  it("does not welcome a project whose tables could not load", () => {
    mockProject({ dataSources: [], failing: ["listDataTables"] });

    render(<DashboardsPage />);

    expect(
      screen.queryByRole("heading", { name: "Welcome to DashFrame" }),
    ).toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(
      /Couldn't load your data tables/,
    );
  });

  it("holds the cards until the tables that name them have loaded", () => {
    mockProject({
      insights: [question("q-recent", "Revenue by region", NOW - DAY)],
      visualizations: [
        { id: "view-1", insightId: "q-recent", createdAt: NOW, updatedAt: NOW },
      ],
      pending: ["listDataTables"],
    });

    render(<DashboardsPage />);

    expect(screen.queryByText("Unknown table")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Start dashboard" }),
    ).toBeNull();
  });

  it("welcomes an empty project, whose blank report opens on its chart picker", async () => {
    const user = userEvent.setup();
    mockProject({ dataSources: [] });

    render(<DashboardsPage />);
    screen.getByRole("heading", { name: "Welcome to DashFrame" });
    await user.click(
      screen.getByRole("button", { name: "Create a blank dashboard" }),
    );

    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith({
        to: `/dashboards/${REPORT_ID}`,
        search: { pickChart: true },
      }),
    );
  });

  describe("welcome file import", () => {
    const parse = vi.fn();

    beforeEach(() => {
      clearConnectorRegistry();
      registerConnector({
        id: "local",
        name: "Local Files",
        sourceType: "file",
        accept: ".csv,.json,text/csv,application/json",
        maxSizeMB: 100,
        parse,
      } as unknown as AnyConnector);
      parse.mockResolvedValue({ fields: [] });
      mockStoreFileTable.mockResolvedValue({
        dataTableId: "table-new",
        dataSourceId: "source-local",
        dataFrameId: "frame-new",
      });
    });

    function drop(...files: File[]) {
      fireEvent.drop(screen.getByTestId("welcome-dropzone"), {
        dataTransfer: { files, types: ["Files"] },
      });
    }

    it("imports a dropped file as a table and opens it", async () => {
      mockProject({ dataSources: [] });
      render(<DashboardsPage />);

      drop(new File(["a,b\n1,2"], "sales.csv", { type: "text/csv" }));

      await waitFor(() =>
        expect(mockNavigate).toHaveBeenCalledWith({
          to: "/data-sources/source-local",
          search: { table: "table-new" },
        }),
      );
      expect(mockStoreFileTable).toHaveBeenCalledWith(
        "sales.csv",
        { fields: [] },
        { overrideTableId: REPORT_ID, tableName: "sales" },
      );
    });

    it("refuses what it cannot import without parsing", () => {
      mockProject({ dataSources: [] });
      render(<DashboardsPage />);

      const cases: [File[], RegExp][] = [
        [
          [new File(["x"], "notes.txt", { type: "text/plain" })],
          /notes.txt" can't be imported/,
        ],
        [
          [
            new File(["a"], "a.csv", { type: "text/csv" }),
            new File(["b"], "b.csv", { type: "text/csv" }),
          ],
          /one file at a time/,
        ],
        [[], /Drop a CSV, Excel or JSON file from your computer/],
      ];
      for (const [files, message] of cases) {
        drop(...files);
        expect(screen.getByRole("alert").textContent).toMatch(message);
      }
      expect(parse).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it("imports one file while a second drop arrives mid-import", async () => {
      let finish!: (value: unknown) => void;
      parse.mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      mockProject({ dataSources: [] });
      render(<DashboardsPage />);

      drop(new File(["a"], "first.csv", { type: "text/csv" }));
      drop(new File(["b"], "second.csv", { type: "text/csv" }));
      await act(async () => finish({ fields: [] }));

      await waitFor(() => expect(mockNavigate).toHaveBeenCalledTimes(1));
      expect(parse).toHaveBeenCalledTimes(1);
      expect(mockStoreFileTable.mock.calls[0]![0]).toBe("first.csv");
    });

    function deferred<T>() {
      let resolve!: (value: T) => void;
      let reject!: (reason: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    it("keeps the welcome and its failure when Local Files appears mid-import", async () => {
      const ingest = deferred<unknown>();
      mockStoreFileTable.mockReturnValueOnce(ingest.promise);
      mockProject({ dataSources: [] });
      const { rerender } = render(<DashboardsPage />);

      drop(new File(["a"], "sales.csv", { type: "text/csv" }));
      await waitFor(() => expect(mockStoreFileTable).toHaveBeenCalled());

      // Storing the file creates Local Files before its table lands.
      mockProject({ dataSources: [{ id: "source-local", type: "local" }] });
      rerender(<DashboardsPage />);
      screen.getByText("Importing sales.csv…");

      await act(async () => ingest.reject(new Error("Disk is full")));
      screen.getByRole("heading", { name: "Welcome to DashFrame" });
      expect(screen.getByRole("alert").textContent).toMatch(/Disk is full/);
      expect(mockNavigate).not.toHaveBeenCalled();

      // The same drop zone retries.
      drop(new File(["a"], "sales.csv", { type: "text/csv" }));
      await waitFor(() =>
        expect(mockNavigate).toHaveBeenCalledWith({
          to: "/data-sources/source-local",
          search: { table: "table-new" },
        }),
      );
    });

    it("does not navigate when the reader left before the import settled", async () => {
      const ingest = deferred<unknown>();
      mockStoreFileTable.mockReturnValueOnce(ingest.promise);
      mockProject({ dataSources: [] });
      const { unmount } = render(<DashboardsPage />);

      drop(new File(["a"], "sales.csv", { type: "text/csv" }));
      await waitFor(() => expect(mockStoreFileTable).toHaveBeenCalled());
      unmount();
      await act(async () =>
        ingest.resolve({
          dataTableId: "table-new",
          dataSourceId: "source-local",
        }),
      );

      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it("runs one of import and blank dashboard, whichever started first", async () => {
      // An import in flight holds off the blank dashboard...
      const parsing = deferred<unknown>();
      parse.mockReturnValueOnce(parsing.promise);
      mockProject({ dataSources: [] });
      const { unmount } = render(<DashboardsPage />);

      drop(new File(["a"], "sales.csv", { type: "text/csv" }));
      const createBlank = screen.getByRole("button", {
        name: "Create a blank dashboard",
      });
      fireEvent.click(createBlank);
      expect(mockCommit).not.toHaveBeenCalled();
      await act(async () => parsing.resolve({ fields: [] }));
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledTimes(1));
      expect(mockNavigate).toHaveBeenCalledWith(
        expect.objectContaining({ to: "/data-sources/source-local" }),
      );
      unmount();

      // ...and a blank dashboard being created holds off a drop.
      vi.clearAllMocks();
      const creating = deferred<unknown>();
      mockCommit.mockReturnValueOnce(creating.promise);
      render(<DashboardsPage />);
      fireEvent.click(
        screen.getByRole("button", { name: "Create a blank dashboard" }),
      );
      drop(new File(["a"], "sales.csv", { type: "text/csv" }));
      expect(
        (
          screen.getByLabelText(
            "Choose a CSV, Excel or JSON file to import",
          ) as HTMLInputElement
        ).disabled,
      ).toBe(true);
      await act(async () => creating.resolve({ results: [] }));
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledTimes(1));
      expect(parse).not.toHaveBeenCalled();
      expect(mockNavigate).toHaveBeenCalledWith({
        to: `/dashboards/${REPORT_ID}`,
        search: { pickChart: true },
      });
    });
  });

  it.each([
    [true, "opens the credentials dialog"],
    [false, "sends the reader to Settings, which says why"],
  ])(
    "connecting an agent when the host can manage credentials=%s %s",
    async (canManageCredentials) => {
      const user = userEvent.setup();
      mockProject({ dataSources: [], canManageCredentials });

      render(<DashboardsPage />);
      await user.click(screen.getByRole("button", { name: "Set up" }));

      if (canManageCredentials) {
        screen.getByRole("dialog", { name: "Access credentials" });
        expect(mockNavigate).not.toHaveBeenCalled();
      } else {
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(mockNavigate).toHaveBeenCalledWith({
          to: "/settings",
          hash: "settings-credentials",
        });
      }
    },
  );
});
