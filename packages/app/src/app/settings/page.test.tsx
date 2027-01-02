import {
  hostMutationMock,
  hostQueryMock,
  nativeQueryMocks,
} from "@/test/native-query-fixture";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type React from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const {
  mockHost,
  mockClearAllData,
  mockReloadRoot,
  mockRevoke,
  mockRefetch,
  mockShowError,
} = vi.hoisted(() => ({
  mockHost: {
    capabilities: { canManageCredentials: true } as {
      canManageCredentials: boolean;
      unavailableReason?: "not-owner" | "no-secret-key" | "no-host-token";
    },
    credentials: [] as unknown[],
    listFails: false,
    runtime: { url: "http://127.0.0.1:4000", mode: "local" } as {
      url: string;
      mode?: "local" | "hosted";
    },
  },
  mockClearAllData: vi.fn(),
  mockReloadRoot: vi.fn(),
  mockRevoke: vi.fn(),
  mockRefetch: vi.fn(),
  mockShowError: vi.fn(),
}));

const SOURCES = [
  {
    id: "src-local",
    type: "local",
    name: "Local Files",
    config: { hasApiKey: false, hasConnectionString: false },
    createdAt: 1,
  },
  {
    id: "src-pg",
    type: "postgres",
    name: "Warehouse",
    config: { hasApiKey: false, hasConnectionString: true },
    createdAt: 2,
  },
];
const TABLES = [
  {
    id: "t1",
    dataSourceId: "src-local",
    fields: [
      { id: "f1", name: "email", sensitivity: "sensitive" },
      { id: "f2", name: "region" },
      { id: "f3", name: "amount", sensitivity: "cleared" },
    ],
  },
  {
    id: "t2",
    dataSourceId: "src-pg",
    fields: [{ id: "f4", name: "order_id", sensitivity: "unclassified" }],
  },
];

vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  ...nativeQueryMocks((ref: { _path: string }) => {
    if (ref._path === "projectInfo")
      return { data: { projectId: "p1", name: "Acme analytics" } };
    if (ref._path === "listDataSources") return { data: SOURCES };
    if (ref._path === "listDataTables") return { data: TABLES };
    throw new Error(`Unexpected query: ${ref._path}`);
  }),
  useConvexConnectionState: () => ({ isWebSocketConnected: true }),
}));
vi.mock("@/data/host", () => ({
  useHostQuery: hostQueryMock((ref: { _path: string }) => {
    if (ref._path === "getAccessCapabilities")
      return mockHost.capabilitiesFail
        ? {
            data: undefined,
            isLoading: false,
            isError: true,
            refetch: mockRefetch,
          }
        : { data: mockHost.capabilities, isLoading: false };
    if (ref._path === "listAccessCredentials") {
      if (!mockHost.capabilities.canManageCredentials)
        throw new Error("listAccessCredentials needs a secret key");
      if (mockHost.listFails)
        return {
          data: undefined,
          isLoading: false,
          isError: true,
          refetch: mockRefetch,
        };
      return {
        data: mockHost.credentials,
        isLoading: false,
        refetch: mockRefetch,
      };
    }
    if (ref._path === "getAccessConnectionInfo")
      return { data: undefined, isLoading: false };
    throw new Error(`Unexpected host query: ${ref._path}`);
  }),
  useHostMutation: hostMutationMock((ref: { _path: string }) => ({
    mutateAsync: ref._path === "revokeAccessCredential" ? mockRevoke : vi.fn(),
  })),
}));
vi.mock("@/data/runtime", () => ({
  getRuntimeConfig: () => mockHost.runtime,
}));
vi.mock("@/lib/platform", () => ({
  usePlatform: () => ({ isMacOS: true, isElectron: false }),
}));
vi.mock("@/lib/stores", () => ({
  useToastStore: () => ({ showError: mockShowError, showSuccess: vi.fn() }),
}));
vi.mock("@/lib/data-access/data-frames", () => ({
  clearAllData: mockClearAllData,
}));
vi.mock("@/lib/clear-all-data-navigation", () => ({
  reloadRootWithFreshWorkspaceState: mockReloadRoot,
}));
// The theme controls are stdui's own and tested there; here only their place.
vi.mock("@wystack/ui-react/views", () => ({
  ThemePanel: ({ inline }: { inline?: boolean }) => (
    <div data-testid="theme-panel" data-inline={String(inline)} />
  ),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    children,
    ...props
  }: React.ComponentProps<"a"> & { to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

import SettingsPage from "./page";

function section(name: string) {
  return screen.getByRole("region", { name });
}

beforeEach(() => {
  mockHost.capabilities = { canManageCredentials: true };
  mockHost.credentials = [];
  mockHost.listFails = false;
  mockHost.capabilitiesFail = false;
  mockRefetch.mockReset();
  mockHost.runtime = { url: "http://127.0.0.1:4000", mode: "local" };
  delete (window as { dashframe?: unknown }).dashframe;
  mockClearAllData.mockReset().mockResolvedValue(undefined);
  mockShowError.mockReset();
  mockReloadRoot.mockReset();
  mockRevoke.mockReset().mockResolvedValue(undefined);
});

describe("SettingsPage", () => {
  it("says the host could not be asked instead of hiding credentials", () => {
    mockHost.capabilitiesFail = true;
    render(<SettingsPage />);
    const credentials = section("Credentials");
    expect(
      within(credentials)
        .getAllByRole("alert")
        .map((alert) => alert.textContent),
    ).toContain("Couldn't check whether this host can store credentials.");
    expect(credentials.textContent).not.toContain("workspace owner");
    fireEvent.click(
      within(credentials).getByRole("button", { name: "Try again" }),
    );
    expect(mockRefetch).toHaveBeenCalledOnce();
  });

  it("lists active access credentials and revokes one", async () => {
    mockHost.credentials = [
      {
        id: "c1",
        name: "Reporting client",
        tokenPrefix: "dfa_12",
        createdAt: Date.UTC(2026, 8, 1),
      },
      {
        id: "c2",
        name: "Old laptop",
        tokenPrefix: "dfa_34",
        createdAt: Date.UTC(2026, 7, 1),
        revokedAt: Date.UTC(2026, 7, 2),
      },
    ];
    render(<SettingsPage />);
    const credentials = section("Credentials");
    expect(within(credentials).getByText("Reporting client")).toBeTruthy();
    expect(within(credentials).queryByText("Old laptop")).toBeNull();

    fireEvent.click(
      within(credentials).getByRole("button", { name: "Revoke" }),
    );
    await waitFor(() => expect(mockRevoke).toHaveBeenCalledWith({ id: "c1" }));
  });

  it("asks before clearing all data, then reloads fresh", async () => {
    render(<SettingsPage />);
    fireEvent.click(
      within(section("Project")).getByRole("button", {
        name: "Clear all data…",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Clear all data?")).toBeTruthy();
    expect(mockClearAllData).not.toHaveBeenCalled();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Clear all data" }),
    );
    await waitFor(() => expect(mockClearAllData).toHaveBeenCalledOnce());
    expect(mockReloadRoot).toHaveBeenCalledOnce();
  });

  it("reports a failed clear in plain words, keeping the host's error out of the page", async () => {
    mockClearAllData.mockRejectedValue(
      new Error("SQLITE_BUSY: database is locked"),
    );
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    render(<SettingsPage />);
    fireEvent.click(
      within(section("Project")).getByRole("button", {
        name: "Clear all data…",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Clear all data" }),
    );
    await waitFor(() =>
      expect(mockShowError).toHaveBeenCalledWith("Failed to clear data", {
        description: "Try again. If it keeps failing, check the host logs.",
      }),
    );
    expect(JSON.stringify(mockShowError.mock.calls)).not.toContain(
      "SQLITE_BUSY",
    );
    expect(consoleError).toHaveBeenCalled();
    expect(mockReloadRoot).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
