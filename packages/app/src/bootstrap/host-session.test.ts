// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { startHostSession } from "./host-session";
import type { HostBootstrapView } from "./host-bootstrap-controller";
import type { HostRuntimeConfig } from "./runtime-transport";

const origin = "https://dashframe.test";
const admitted = {
  mode: "hosted",
  status: "admitted",
  subject: "user-a",
  workspaceId: "workspace-a",
  config: { convexUrl: `${origin}/api/convex` },
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("runtime access invalidation", () => {
  it.each(["denied", "unavailable"] as const)(
    "closes the runtime after %s notification",
    async (reason) => {
      const fetcher = vi
        .fn()
        .mockImplementationOnce(async () => Response.json(admitted))
        .mockImplementation(async () =>
          Response.json({ mode: "hosted", status: "revoked" }),
        );
      vi.stubGlobal("fetch", fetcher);
      let notify: ((reason: "denied" | "unavailable") => void) | undefined;
      const close = vi.fn(async () => {});
      const views: HostBootstrapView<
        HostRuntimeConfig,
        { close: typeof close }
      >[] = [];
      const session = startHostSession({
        hostUrl: origin,
        createRuntime: (_config, callback) => {
          notify = callback;
          return { close };
        },
        publish: (view) => views.push(view),
        unmount: vi.fn(),
      });
      await vi.waitFor(() => expect(notify).toBeDefined());
      close.mockImplementationOnce(async () => {
        expect(views.at(-1)?.status).toBe("loading");
      });
      notify!(reason);
      await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
      expect(views.at(-1)?.status).toBe(
        reason === "denied" ? "pending-admission" : "unavailable",
      );
      expect(fetcher).toHaveBeenCalledTimes(reason === "denied" ? 2 : 1);
      await session.teardown();
    },
  );
});

it("signs out through the fixed POST action then rechecks, with no redirect fallback", async () => {
  const fetcher = vi
    .fn()
    .mockImplementationOnce(async () =>
      Response.json({ mode: "hosted", status: "pending" }),
    )
    .mockImplementationOnce(async () => new Response(null, { status: 204 }))
    .mockImplementationOnce(async () =>
      Response.json({ mode: "hosted", status: "signed-out" }, { status: 401 }),
    );
  vi.stubGlobal("fetch", fetcher);
  const publish = vi.fn();
  const createRuntime = vi.fn(() => ({ close: async () => {} }));
  const session = startHostSession({
    hostUrl: origin,
    createRuntime,
    publish,
    unmount: vi.fn(),
  });
  await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
  publish.mock.calls.at(-1)![0].onSignOut();
  await vi.waitFor(() =>
    expect(publish.mock.calls.at(-1)![0].status).toBe("signed-out"),
  );
  expect(fetcher.mock.calls[1]).toEqual([
    new URL(`${origin}/auth/logout`),
    expect.objectContaining({
      method: "POST",
      redirect: "error",
      credentials: "same-origin",
    }),
  ]);
  expect(createRuntime).not.toHaveBeenCalled();
  await session.teardown();
});
