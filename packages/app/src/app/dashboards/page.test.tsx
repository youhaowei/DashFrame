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
  }: {
    insights?: unknown[];
    visualizations?: unknown[];
    dataSources?: unknown[];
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
      if (ref._path === "getAccessConnectionInfo")
        return {
          data: {
            endpoint: "http://127.0.0.1:4000/mcp",
            authentication: "none",
          },
          isLoading: false,
        };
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

  describe("welcome file import", () => {
    const parse = vi.fn();
    const parsed = { fields: [], arrowBuffer: new Uint8Array(8) };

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
      parse.mockResolvedValue(parsed);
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
      await act(async () => parsing.resolve(parsed));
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

  it("connects an agent without a key on a local host", async () => {
    const user = userEvent.setup();
    mockProject({ dataSources: [] });

    render(<DashboardsPage />);
    await user.click(screen.getByRole("button", { name: "Set up" }));

    const dialog = screen.getByRole("dialog", { name: "Connect your agent" });
    expect(dialog.textContent).toContain(
      "claude mcp add --scope user --transport http dashframe http://127.0.0.1:4000/mcp",
    );
    expect(dialog.textContent).not.toContain("access key");
  });
});
