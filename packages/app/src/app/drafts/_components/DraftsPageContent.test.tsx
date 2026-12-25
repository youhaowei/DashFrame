import {
  nativeMutationMock,
  nativeQueryMocks,
} from "@/test/native-query-fixture";
/**
 * DraftsPageContent — the drafts workbench.
 *
 * - Tabs: every draft waiting for review fills the top bar; the open tab
 *   follows the URL and falls back to the most recent draft; closing a tab
 *   hides it without discarding the draft.
 * - Centre: a rejected revision is shown, not reported as applied; a failed
 *   list is not an empty one.
 * - Panes: the left pane holds the draft's origin and status.
 * - Lifecycle: publish and discard still reach their mutations.
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const {
  mockListDrafts,
  mockReview,
  mockPublish,
  mockDiscard,
  mockRevise,
  mockResolve,
  mockSendBack,
  mockListFeedback,
  mockNavigate,
  mockClientQuery,
} = vi.hoisted(() => ({
  mockListDrafts: vi.fn(),
  mockReview: vi.fn(),
  mockPublish: vi.fn(),
  mockDiscard: vi.fn(),
  mockRevise: vi.fn(),
  mockResolve: vi.fn(),
  mockSendBack: vi.fn(),
  mockListFeedback: vi.fn(),
  mockNavigate: vi.fn(),
  mockClientQuery: vi.fn(),
}));

vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  ...nativeQueryMocks((ref: { _path: string }, options?: { args: unknown }) => {
    if (ref._path === "listDrafts") return mockListDrafts();
    if (ref._path === "listDraftFeedback") return mockListFeedback();
    if (/^list(Visualizations|Insights|DataTables)$/.test(ref._path))
      return { data: [] };
    if (ref._path === "draftPublishReview")
      return mockReview((options!.args as { draftId: string }).draftId);
    throw new Error(`Unexpected query: ${ref._path}`);
  }),
  useMutation: nativeMutationMock((ref: { _path: string }) => {
    const mutations: Record<string, unknown> = {
      publishDraft: mockPublish,
      discardDraft: mockDiscard,
      reviseDraft: mockRevise,
      resolveDraftConflicts: mockResolve,
      sendDraftBack: mockSendBack,
    };
    if (!(ref._path in mutations))
      throw new Error(`Unexpected mutation: ${ref._path}`);
    return { mutateAsync: mutations[ref._path] };
  }),
}));

vi.mock("@/data/runtime", () => ({
  getConvexClient: () => ({ query: mockClientQuery }),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

// The app shell's chrome is not under test; render the page body directly.
vi.mock("@/components/layouts/AppLayout", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useNavigate: () => mockNavigate,
}));

import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  TopBarTabsProvider,
  useRegisteredTopBarTabs,
} from "@/components/shell/topbar-tabs";
import { PlatformProvider } from "@/lib/platform";
import { useConfirmDialogStore } from "@/lib/stores";
import { useShellStore } from "@/lib/stores/shell-store";
import { useClosedDraftTabs } from "./closed-draft-tabs";
import DraftsPageContent from "./DraftsPageContent";
import { useUnsentComments } from "./unsent-comments";

// ── Fixtures ──────────────────────────────────────────────────────────────────

const OLDER = {
  draftId: "draft-older",
  createdAt: "2026-09-01T10:00:00.000Z",
  updatedAt: "2026-09-01T10:00:00.000Z",
  commandCount: 1,
  kinds: { renameNode: 1 },
  paths: ["renameNode"],
  intent: null,
  title: 'Rename to "Orders 2026"',
  openFeedbackCount: 0,
  createdBy: "user" as const,
};
const NEWER = {
  draftId: "draft-newer",
  createdAt: "2026-09-02T10:00:00.000Z",
  updatedAt: "2026-09-03T10:00:00.000Z",
  commandCount: 2,
  kinds: { createInsightCmd: 1, setInsightFilter: 1 },
  paths: ["createInsightCmd", "setInsightFilter"],
  intent: null,
  title: 'Create question "Revenue by region"',
  openFeedbackCount: 0,
  createdBy: "service" as const,
};

const INSIGHT_ID = "11111111-1111-4111-8111-111111111111";
const DASHBOARD_ID = "33333333-3333-4333-8333-333333333333";

/** A new insight with a filter whose value the agent left to the reviewer. */
function newerReview() {
  return {
    draftId: NEWER.draftId,
    commands: [
      { path: "createInsightCmd", hasArgs: true, lateBoundCount: 0 },
      {
        path: "setInsightFilter",
        hasArgs: true,
        lateBoundCount: 1,
      },
    ],
    commandCount: 2,
    logSignature: "sig-newer",
    conflicts: [],
    revision: 1,
    diff: {
      mode: "preview",
      directNodes: [
        {
          nodeId: INSIGHT_ID,
          kind: "insight",
          name: "Revenue by region",
          change: "create",
          intent: [
            {
              command: "CreateInsight",
              summary: 'Create question "Revenue by region"',
              commandIndex: 0,
            },
            {
              command: "SetInsightFilter",
              summary: "Update filters",
              commandIndex: 1,
            },
          ],
          before: null,
          proposedDefinition: {},
        },
      ],
      affectedDownstream: [],
      tablesWritten: [],
    },
    lateBound: [
      {
        commandIndex: 1,
        path: "setInsightFilter",
        jsonPath: "$.filters[0].value",
        kind: "value",
        label: "Region",
        refType: "placeholder",
      },
    ],
    publishBlocked: true,
    draftExists: true,
  };
}

function olderReview() {
  return {
    draftId: OLDER.draftId,
    commands: [{ path: "renameNode", hasArgs: true, lateBoundCount: 0 }],
    commandCount: 1,
    logSignature: "sig-older",
    conflicts: [],
    revision: 1,
    diff: {
      mode: "preview",
      directNodes: [
        {
          nodeId: "22222222-2222-4222-8222-222222222222",
          kind: "dataTable",
          name: "Orders",
          change: "update",
          intent: [
            {
              command: "RenameNode",
              summary: 'Rename to "Orders 2026"',
              commandIndex: 0,
            },
          ],
          before: { name: "Orders" },
          proposedDefinition: { name: "Orders 2026" },
        },
      ],
      affectedDownstream: [],
      tablesWritten: [],
    },
    lateBound: [],
    publishBlocked: false,
    draftExists: true,
  };
}

function givenDrafts(drafts: Array<typeof OLDER | typeof NEWER>) {
  const reviews: Record<string, unknown> = {
    [OLDER.draftId]: olderReview(),
    [NEWER.draftId]: newerReview(),
  };
  mockListDrafts.mockReturnValue({ data: drafts });
  mockReview.mockImplementation((draftId: string) => ({
    data: reviews[draftId],
  }));
}

/** Mirrors the top-bar slot: what the page registered, as clickable tabs. */
function TopBarProbe() {
  const tabs = useRegisteredTopBarTabs();
  if (!tabs) return <p data-testid="no-tabs" />;
  return (
    <div role="tablist" aria-label={tabs.label}>
      {tabs.tabs.map((tab) => (
        <span key={tab.id}>
          <button
            type="button"
            role="tab"
            aria-selected={tab.id === tabs.activeId}
            onClick={() => tabs.onSelect(tab.id)}
          >
            {tab.label}
          </button>
          {tab.closable && (
            <button type="button" onClick={() => tabs.onClose?.(tab.id)}>
              Close {tab.label}
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

/** The routes' part: the open draft lives in the URL, here in state. */
function Page({ initialDraftId = null }: { initialDraftId?: string | null }) {
  const [draftId, setDraftId] = useState<string | null>(initialDraftId);
  mockNavigate.mockImplementation(
    (to: { to: string; params?: { draftId: string } }) => {
      if (to.to === "/drafts/$draftId") setDraftId(to.params!.draftId);
      else if (to.to === "/drafts") setDraftId(null);
    },
  );
  return (
    <PlatformProvider>
      <TopBarTabsProvider>
        <TopBarProbe />
        <DraftsPageContent draftId={draftId} />
        <ConfirmDialog />
      </TopBarTabsProvider>
    </PlatformProvider>
  );
}

const tabs = () => within(screen.getByRole("tablist", { name: "Drafts" }));

beforeEach(() => {
  vi.clearAllMocks();
  useConfirmDialogStore.getState().close();
  useShellStore.setState({ workbenchPanes: {} });
  useClosedDraftTabs.setState({ closed: new Set() });
  useUnsentComments.setState({ byDraft: new Map(), sending: new Set() });
  mockRevise.mockResolvedValue(null);
  mockListFeedback.mockReturnValue({ data: [] });
  mockPublish.mockResolvedValue(null);
  mockDiscard.mockResolvedValue(null);
  mockClientQuery.mockResolvedValue([]);
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("DraftsPageContent — draft tabs", () => {
  it("puts one tab per draft, oldest first, and opens the most recent", () => {
    givenDrafts([NEWER, OLDER]);
    render(<Page />);

    expect(
      tabs()
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual([OLDER.title, NEWER.title]);
    expect(
      tabs()
        .getByRole("tab", { name: NEWER.title })
        .getAttribute("aria-selected"),
    ).toBe("true");
    screen.getByRole("tabpanel", { name: NEWER.title });
    screen.getByRole("heading", { level: 1, name: NEWER.title });
    expect(mockNavigate).toHaveBeenCalledWith({
      to: "/drafts/$draftId",
      params: { draftId: NEWER.draftId },
      replace: true,
    });
  });

  it("opens the draft named in the URL, and another when its tab is chosen", async () => {
    givenDrafts([OLDER, NEWER]);
    render(<Page initialDraftId={OLDER.draftId} />);
    screen.getByRole("tabpanel", { name: OLDER.title });

    await userEvent.click(tabs().getByRole("tab", { name: NEWER.title }));
    expect(mockNavigate).toHaveBeenCalledWith({
      to: "/drafts/$draftId",
      params: { draftId: NEWER.draftId },
      replace: true,
    });
    screen.getByRole("tabpanel", { name: NEWER.title });
  });

  it("keeps the open draft when another one is updated in the background", async () => {
    givenDrafts([OLDER, NEWER]);
    const { rerender } = render(<Page />);
    screen.getByRole("tabpanel", { name: NEWER.title });

    // The older draft is revised by its agent and becomes the most recent.
    mockListDrafts.mockReturnValue({
      data: [{ ...OLDER, updatedAt: "2026-09-04T10:00:00.000Z" }, NEWER],
    });
    await act(async () => rerender(<Page />));

    screen.getByRole("tabpanel", { name: NEWER.title });
  });

  it("tells apart drafts that start with the same change", () => {
    const twin = {
      ...NEWER,
      draftId: "draft-twin",
      createdAt: "2026-09-02T15:30:00.000Z",
    };
    givenDrafts([NEWER, twin, OLDER]);
    render(<Page />);

    const labels = tabs()
      .getAllByRole("tab")
      .map((tab) => tab.textContent);
    expect(labels[0]).toBe(OLDER.title);
    expect(labels[1]).toMatch(new RegExp(`^${NEWER.title} · `));
    expect(labels[2]).toMatch(new RegExp(`^${NEWER.title} · `));
    expect(labels[1]).not.toBe(labels[2]);
  });

  it("closes a tab without discarding its draft", async () => {
    givenDrafts([OLDER, NEWER]);
    render(<Page />);

    await userEvent.click(
      screen.getByRole("button", { name: `Close ${NEWER.title}` }),
    );

    expect(
      tabs()
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual([OLDER.title]);
    screen.getByRole("tabpanel", { name: OLDER.title });
    expect(mockDiscard).not.toHaveBeenCalled();
  });

  it("offers the closed drafts back once every tab is closed", async () => {
    givenDrafts([NEWER]);
    render(<Page />);

    await userEvent.click(
      screen.getByRole("button", { name: `Close ${NEWER.title}` }),
    );
    screen.getByRole("heading", { name: "No drafts open" });
    screen.getByTestId("no-tabs");

    await userEvent.click(screen.getByRole("button", { name: "Open drafts" }));
    screen.getByRole("tabpanel", { name: NEWER.title });
  });
});

describe("DraftsPageContent — empty and loading states", () => {
  it("reports a failed list without claiming there are no drafts", () => {
    mockListDrafts.mockReturnValue({ isError: true });
    render(<Page />);

    screen.getByRole("alert");
    screen.getByRole("heading", { name: "Couldn't load drafts" });
    screen.getByRole("button", { name: "Try again" });
    expect(screen.queryByText("No changes waiting for review")).toBeNull();
  });
});

describe("DraftsPageContent — panes", () => {
  it("shows where the draft came from and why it cannot publish yet", () => {
    givenDrafts([NEWER]);
    render(<Page />);

    screen.getByRole("heading", { name: "Draft" });
    screen.getByText("MCP or the API (authenticated client)");
    screen.getByText("1 value to fill in");
    // The header counts the cards the centre lists; the pane, the steps
    // behind them.
    screen.getByText("1 change");
    screen.getByText("2 steps");
    expect(
      (screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });
});

describe("DraftsPageContent — centre and lifecycle", () => {
  it("removes a step from the draft after confirmation", async () => {
    givenDrafts([NEWER]);
    render(<Page />);

    await userEvent.click(
      screen.getByRole("button", { name: /^Revenue by region/ }),
    );
    await userEvent.click(
      within(
        screen.getByRole("listitem", { name: "Update filters" }),
      ).getByRole("button", { name: "Remove" }),
    );
    screen.getByText("Remove this change from the draft?");
    await userEvent.click(
      screen.getByRole("button", { name: "Remove change" }),
    );

    expect(mockRevise).toHaveBeenCalledWith({
      draftId: NEWER.draftId,
      expectedLogSignature: "sig-newer",
      ops: [{ type: "removeCommand", commandIndex: 1 }],
    });
  });

  it("shows a rejected revision instead of reporting it applied", async () => {
    givenDrafts([NEWER]);
    mockRevise.mockRejectedValue(new Error("changed since review"));
    render(<Page />);

    const input = screen.getByRole("textbox", { name: /Value.*Region/ });
    await userEvent.type(input, "EMEA");
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));

    await screen.findByText(/This draft changed while you were reviewing it/);
    expect((input as HTMLInputElement).value).toBe("EMEA");
  });

  it("publishes a ready draft and moves on to the drafts still waiting", async () => {
    givenDrafts([OLDER, NEWER]);
    mockClientQuery.mockResolvedValue([NEWER]);
    render(<Page initialDraftId={OLDER.draftId} />);

    await userEvent.click(screen.getByRole("button", { name: "Publish" }));

    expect(mockPublish).toHaveBeenCalledWith({
      draftId: OLDER.draftId,
      expectedCommandCount: "1",
      expectedLogSignature: "sig-older",
    });
    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith({
        to: "/drafts/$draftId",
        params: { draftId: NEWER.draftId },
        replace: true,
      }),
    );
  });

  it("opens the published dashboard and stays there, offering the next draft", async () => {
    givenDrafts([OLDER, NEWER]);
    mockClientQuery.mockResolvedValue([NEWER]);
    const review = olderReview();
    mockReview.mockImplementation((draftId: string) => ({
      data:
        draftId === OLDER.draftId
          ? {
              ...review,
              diff: {
                ...review.diff,
                affectedDownstream: [
                  {
                    nodeId: DASHBOARD_ID,
                    kind: "dashboard",
                    name: "Weekly sales",
                    edge: "visualization->dashboard",
                    via: {
                      kind: "dataTable",
                      id: review.diff.directNodes[0]?.nodeId,
                    },
                    flag: "stale",
                  },
                ],
              },
            }
          : newerReview(),
    }));
    render(<Page initialDraftId={OLDER.draftId} />);
    mockNavigate.mockClear();

    await userEvent.click(screen.getByRole("button", { name: "Publish" }));

    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    // Nothing pins the next draft into the URL over the dashboard.
    expect(mockNavigate.mock.calls).toEqual([
      [
        {
          to: "/dashboards/$dashboardId",
          params: { dashboardId: DASHBOARD_ID },
          replace: true,
        },
      ],
    ]);
    expect(toast.success).toHaveBeenCalledWith(
      "Draft published",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Review next draft" }),
      }),
    );
  });

  it("never reopens a published draft the list still shows", async () => {
    givenDrafts([OLDER, NEWER]);
    // Both the subscription and the refresh still list the published draft.
    mockClientQuery.mockResolvedValue([OLDER, NEWER]);
    // Make the most recent draft publishable.
    mockReview.mockImplementation((draftId: string) => ({
      data:
        draftId === NEWER.draftId
          ? { ...newerReview(), lateBound: [], publishBlocked: false }
          : olderReview(),
    }));
    render(<Page />);
    screen.getByRole("tabpanel", { name: NEWER.title });
    // Opening /drafts pinned NEWER into the URL; only later calls matter.
    mockNavigate.mockClear();

    await userEvent.click(screen.getByRole("button", { name: "Publish" }));

    await screen.findByRole("tabpanel", { name: OLDER.title });
    expect(
      tabs()
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual([OLDER.title]);
    const pinnedBack = mockNavigate.mock.calls.filter(
      ([to]) => to.params?.draftId === NEWER.draftId,
    );
    expect(pinnedBack).toHaveLength(0);
  });

  it("shows the empty state after discarding the only draft the list still shows", async () => {
    const user = userEvent.setup();
    givenDrafts([NEWER]);
    mockClientQuery.mockResolvedValue([NEWER]);
    render(<Page />);

    await user.click(
      screen.getByRole("button", { name: "More draft actions" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Discard draft/ }),
    );
    mockNavigate.mockClear();
    await act(async () => {
      await user.click(screen.getByRole("button", { name: "Discard draft" }));
    });

    await screen.findByRole("heading", {
      name: "No changes waiting for review",
    });
    expect(mockNavigate).toHaveBeenCalledWith({ to: "/drafts", replace: true });
    expect(
      mockNavigate.mock.calls.some(
        ([to]) => to.params?.draftId === NEWER.draftId,
      ),
    ).toBe(false);
  });

  it("tells apart drafts that share a label and a creation minute", () => {
    const twin = { ...NEWER, draftId: "twin-draft" };
    givenDrafts([NEWER, twin]);
    render(<Page />);

    const labels = tabs()
      .getAllByRole("tab")
      .map((tab) => tab.textContent);
    expect(new Set(labels).size).toBe(2);
    expect(labels.some((label) => label?.endsWith(" · draft-"))).toBe(true);
    expect(labels.some((label) => label?.endsWith(" · twin-d"))).toBe(true);
  });

  it("discards the open draft only after confirmation", async () => {
    const user = userEvent.setup();
    givenDrafts([NEWER]);
    render(<Page />);

    await user.click(
      screen.getByRole("button", { name: "More draft actions" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Discard draft/ }),
    );
    expect(screen.getByRole("dialog").textContent).toContain(
      "Discard all 2 changes?",
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mockDiscard).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "More draft actions" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Discard draft/ }),
    );
    await act(async () => {
      await user.click(screen.getByRole("button", { name: "Discard draft" }));
    });

    await waitFor(() =>
      expect(mockDiscard).toHaveBeenCalledWith({
        draftId: NEWER.draftId,
        expectedCommandCount: 2,
        expectedLogSignature: "sig-newer",
      }),
    );
  });

  it("will not discard steps that arrived while the dialog was open", async () => {
    const user = userEvent.setup();
    givenDrafts([OLDER]);
    const { rerender } = render(<Page />);

    await user.click(
      screen.getByRole("button", { name: "More draft actions" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Discard draft/ }),
    );
    expect(screen.getByRole("dialog").textContent).toContain(
      "Discard this change?",
    );

    // An agent appends a second step before the reviewer confirms.
    mockListDrafts.mockReturnValue({ data: [{ ...OLDER, commandCount: 2 }] });
    rerender(<Page />);

    within(screen.getByRole("dialog")).getByRole("alert");
    const confirm = screen.getByRole("button", { name: "Discard draft" });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    await user.click(confirm);
    expect(mockDiscard).not.toHaveBeenCalled();
  });

  it("will not discard a draft whose steps were replaced while the dialog was open", async () => {
    const user = userEvent.setup();
    givenDrafts([OLDER]);
    const { rerender } = render(<Page />);

    await user.click(
      screen.getByRole("button", { name: "More draft actions" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Discard draft/ }),
    );

    // The step is swapped for a different one: same count, new signature.
    mockReview.mockReturnValue({
      data: { ...olderReview(), logSignature: "sig-replaced" },
    });
    rerender(<Page />);

    within(screen.getByRole("dialog")).getByRole("alert");
    const confirm = screen.getByRole("button", { name: "Discard draft" });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    await user.click(confirm);
    expect(mockDiscard).not.toHaveBeenCalled();
  });

  it("offers Discard only once the review shows the steps", async () => {
    const user = userEvent.setup();
    givenDrafts([OLDER]);
    mockReview.mockReturnValue({ data: undefined, isLoading: true });
    render(<Page />);

    await user.click(
      screen.getByRole("button", { name: "More draft actions" }),
    );
    const item = await screen.findByRole("menuitem", { name: /Discard draft/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    await user.click(item);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps count-guarded Discard available when preview fails", async () => {
    const user = userEvent.setup();
    givenDrafts([OLDER]);
    mockReview.mockReturnValue({ data: undefined, isError: true });
    render(<Page />);

    await user.click(
      screen.getByRole("button", { name: "More draft actions" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Discard draft/ }),
    );
    await act(async () => {
      await user.click(screen.getByRole("button", { name: "Discard draft" }));
    });

    await waitFor(() =>
      expect(mockDiscard).toHaveBeenCalledWith({
        draftId: OLDER.draftId,
        expectedCommandCount: 1,
      }),
    );
  });

  it("publishes once when Publish is activated twice in a row", async () => {
    givenDrafts([OLDER]);
    mockPublish.mockReturnValue(new Promise(() => {}));
    render(<Page />);

    const publish = screen.getByRole("button", { name: "Publish" });
    act(() => {
      publish.click();
      publish.click();
    });

    expect(mockPublish).toHaveBeenCalledTimes(1);
  });

  it("holds Publish until every conflict has a choice, then sends the choices", async () => {
    const user = userEvent.setup();
    givenDrafts([OLDER]);
    const place = {
      kind: "dashboard",
      nodeId: INSIGHT_ID,
      name: "Weekly sales",
      property: "name",
      live: "Weekly sales",
      draft: "Orders 2026",
    };
    mockReview.mockReturnValue({
      data: {
        ...olderReview(),
        publishBlocked: true,
        conflicts: [
          {
            key: "both-renamed",
            reason: "edited",
            places: [place],
            commandIndexes: [0],
            canKeepDraft: true,
          },
          {
            key: "gone",
            reason: "liveDeleted",
            places: [{ ...place, name: "Old board", property: "artifact" }],
            commandIndexes: [0],
            canKeepDraft: false,
          },
        ],
      },
    });
    render(<Page />);

    expect(screen.getByRole("button", { name: "Publish" })).toHaveProperty(
      "disabled",
      true,
    );
    const renamed = screen.getByRole("group", { name: /Name.*Weekly sales/ });
    expect(renamed.textContent).toContain("“Orders 2026”");
    // A deleted artifact has no draft version left to keep.
    const gone = screen.getByRole("group", { name: /Old board.*was deleted/ });
    expect(within(gone).getAllByRole("radio")).toHaveLength(1);

    await user.click(
      within(renamed).getByRole("radio", { name: /^Use the draft's/ }),
    );
    const apply = screen.getByRole("button", { name: "Apply choices" });
    expect(apply).toHaveProperty("disabled", true);
    await user.click(within(gone).getByRole("radio"));
    await user.click(apply);

    expect(mockResolve).toHaveBeenCalledWith({
      draftId: OLDER.draftId,
      expectedLogSignature: "sig-older",
      choices: [
        { key: "both-renamed", keep: "draft" },
        { key: "gone", keep: "live" },
      ],
    });
  });
});

describe("DraftsPageContent — sending a draft back", () => {
  it("sends the comment for the open draft and keeps it when sending fails", async () => {
    givenDrafts([OLDER, NEWER]);
    mockSendBack.mockRejectedValueOnce(new Error("offline"));
    render(<Page />);
    const box = screen.getByLabelText<HTMLTextAreaElement>(
      "What should change?",
    );
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Send back",
    });
    expect(send.disabled).toBe(true);

    await userEvent.type(box, "Group by channel");
    await userEvent.click(send);
    await screen.findByText(/Couldn't send this/);
    expect(box.value).toBe("Group by channel");

    mockSendBack.mockResolvedValueOnce({ feedbackId: "f" });
    await userEvent.click(send);
    await waitFor(() => expect(box.value).toBe(""));
    expect(mockSendBack).toHaveBeenLastCalledWith({
      draftId: NEWER.draftId,
      message: "Group by channel",
    });
  });

  it("asks before publishing while a comment is unanswered, and only for the draft it asked about", async () => {
    const user = userEvent.setup();
    givenDrafts([{ ...OLDER, openFeedbackCount: 1 }]);
    mockListFeedback.mockReturnValue({
      data: [
        { feedbackId: "f1", message: "Leave out refunds", reply: null },
        { feedbackId: "f2", message: "Use euros", reply: "Done" },
      ],
    });
    const { rerender } = render(<Page />);

    await user.click(screen.getByRole("button", { name: "Publish" }));
    const dialog = within(screen.getByRole("dialog"));
    dialog.getByText("Leave out refunds");
    expect(dialog.queryByText("Use euros")).toBeNull();
    expect(mockPublish).not.toHaveBeenCalled();

    // The agent revises the draft before the reviewer confirms.
    mockReview.mockReturnValue({
      data: { ...olderReview(), logSignature: "sig-replaced" },
    });
    rerender(<Page />);
    const confirm = dialog.getByRole("button", { name: "Publish anyway" });
    expect(confirm).toHaveProperty("disabled", true);

    mockReview.mockReturnValue({ data: olderReview() });
    rerender(<Page />);
    await user.click(confirm);
    expect(mockPublish).toHaveBeenCalledWith({
      draftId: OLDER.draftId,
      expectedCommandCount: "1",
      expectedLogSignature: "sig-older",
    });
  });

  it("keeps an unsent comment with its draft and asks before a publish deletes it", async () => {
    const user = userEvent.setup();
    givenDrafts([OLDER, NEWER]);
    const { rerender } = render(<Page initialDraftId={OLDER.draftId} />);
    const box = () =>
      screen.getByLabelText<HTMLTextAreaElement>("What should change?");
    await user.type(box(), "Use euros");

    // Opening another draft neither moves nor loses it.
    await user.click(tabs().getByRole("tab", { name: NEWER.title }));
    expect(box().value).toBe("");
    await user.click(tabs().getByRole("tab", { name: OLDER.title }));

    // Nor does it offer to send a comment that is already on its way.
    let failSend = (_: Error) => {};
    mockSendBack.mockReturnValueOnce(
      new Promise((_, reject) => {
        failSend = reject;
      }),
    );
    const send = () => screen.getByRole("button", { name: "Send back" });
    await user.click(send());
    await user.click(tabs().getByRole("tab", { name: NEWER.title }));
    await user.click(tabs().getByRole("tab", { name: OLDER.title }));
    expect(send()).toHaveProperty("disabled", true);
    await act(async () => failSend(new Error("offline")));

    await user.click(screen.getByRole("button", { name: "Publish" }));
    const dialog = within(screen.getByRole("dialog"));
    dialog.getByText("Use euros");
    expect(mockPublish).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: "Keep reviewing" }));
    expect(box().value).toBe("Use euros");

    // A refused publish leaves the comment in the box.
    mockPublish.mockRejectedValueOnce(new Error("offline"));
    await user.click(screen.getByRole("button", { name: "Publish" }));
    await user.click(screen.getByRole("button", { name: "Publish anyway" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(box().value).toBe("Use euros");

    // If the draft closes elsewhere, the dialog never shows another's comment.
    useUnsentComments.getState().write(NEWER.draftId, "Another draft's note");
    await user.click(screen.getByRole("button", { name: "Publish" }));
    givenDrafts([NEWER]);
    rerender(<Page initialDraftId={OLDER.draftId} />);
    const open = within(screen.getByRole("dialog"));
    open.getByText("Use euros");
    expect(open.queryByText("Another draft's note")).toBeNull();
  });
});
