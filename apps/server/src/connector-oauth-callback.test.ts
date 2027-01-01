import type { ApplicationOperations } from "./host/application";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  handleConnectorOAuthCallback,
  handleConnectorResumeLanding,
  handleConnectorSetupResume,
} from "./connector-oauth-callback";
import { ConnectorSetupGateError } from "./connector-setup/session-store";

function fakeApp(
  execute: ApplicationOperations["execute"],
): ApplicationOperations {
  const app: ApplicationOperations = { execute, forPrincipal: () => app };
  return app;
}

describe("connector OAuth browser routes", () => {
  it("does not accept a caller-selected principal from callback query parameters or headers", async () => {
    const execute = vi.fn(async () => ({ state: "connected" }));
    const hono = new Hono();
    hono.get("/api/connectors/oauth/callback", (c) =>
      handleConnectorOAuthCallback(c, fakeApp(execute)),
    );
    const response = await hono.request(
      "/api/connectors/oauth/callback?state=opaque&code=authorization-code&userId=attacker",
      {
        headers: {
          Authorization: "Bearer attacker-selected-identity",
          "X-User-Id": "attacker",
        },
      },
    );
    expect(response.status).toBe(200);
    expect(execute).toHaveBeenCalledExactlyOnceWith("completeConnectorOAuth", {
      state: "opaque",
      code: "authorization-code",
      oauthError: undefined,
    });
  });

  describe("link back into the web app", () => {
    function callbackPage(
      result: unknown,
      appHref?: (route: string) => string,
    ) {
      const hono = new Hono();
      hono.get("/api/connectors/oauth/callback", (c) =>
        handleConnectorOAuthCallback(
          c,
          fakeApp(
            vi.fn(async () => {
              if (result instanceof Error) throw result;
              return result;
            }),
          ),
          appHref,
        ),
      );
      // Redirect-looking parameters an attacker could append to the callback.
      return hono.request(
        "/api/connectors/oauth/callback?state=s&code=c&next=https://evil.example&redirect_uri=https://evil.example&return_to=//evil.example",
      );
    }
    const app = (route: string) => `http://127.0.0.1:3000${route}`;

    it.each([
      [
        "a connected source",
        { state: "connected", dataSourceId: "source-1" },
        "http://127.0.0.1:3000/data-sources/source-1",
      ],
      [
        "a restart",
        { state: "awaiting-user-auth" },
        "http://127.0.0.1:3000/data-sources",
      ],
      [
        "a dead session",
        { state: "expired" },
        "http://127.0.0.1:3000/data-sources",
      ],
      [
        "a rejected callback",
        new ConnectorSetupGateError("state-mismatch"),
        "http://127.0.0.1:3000/data-sources",
      ],
    ])(
      "links %s to the server-chosen app route, ignoring query parameters",
      async (_label, result, href) => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const html = await (await callbackPage(result, app)).text();
        warn.mockRestore();
        expect(
          [...html.matchAll(/<a href="([^"]*)"/gu)].map((m) => m[1]),
        ).toEqual([href]);
        expect(html).not.toContain("evil");
      },
    );
  });

  it("executes on the application it was given, with no principal argument, on the callback and both resume paths", async () => {
    const call = vi.fn(async (operation: string, _input: unknown) =>
      operation === "completeConnectorOAuth"
        ? { state: "connected" }
        : {
            state: "awaiting-user-auth",
            authorizeUrl: "https://accounts.google.com/authorize",
          },
    );
    const executeSpy = vi.fn(async (...args: unknown[]) => {
      if (args.length !== 2) {
        throw new Error("Principal mismatch");
      }
      return call(args[0] as string, args[1]);
    });
    const bound = fakeApp(
      executeSpy as unknown as ApplicationOperations["execute"],
    );
    const hono = new Hono();
    hono.get("/api/connectors/oauth/callback", (c) =>
      handleConnectorOAuthCallback(c, bound),
    );
    hono.get("/api/connectors/setup/:sessionId/resume", (c) =>
      handleConnectorSetupResume(c, bound),
    );
    hono.get("/", (c) => handleConnectorResumeLanding(c, bound));

    expect(
      (
        await hono.request(
          "/api/connectors/oauth/callback?state=opaque&code=code",
        )
      ).status,
    ).toBe(200);
    expect(
      (await hono.request("/api/connectors/setup/session/resume")).status,
    ).toBe(200);
    expect(
      (
        await hono.request("/?resumeConnector=session", {
          redirect: "manual",
        })
      ).status,
    ).toBe(302);
    expect(call.mock.calls).toEqual([
      [
        "completeConnectorOAuth",
        { state: "opaque", code: "code", oauthError: undefined },
      ],
      ["reissueConnectorSetupResume", { sessionId: "session" }],
      ["reissueConnectorSetupResume", { sessionId: "session" }],
    ]);
  });

  it("renders a generic error and logs only a session-free gate code", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const call = vi.fn(async () => {
      throw new ConnectorSetupGateError("state-mismatch");
    });
    const hono = new Hono();
    hono.get("/api/connectors/oauth/callback", (c) =>
      handleConnectorOAuthCallback(c, fakeApp(call)),
    );
    const secretState = `${crypto.randomUUID()}.secret-nonce`;
    const response = await hono.request(
      `/api/connectors/oauth/callback?state=${encodeURIComponent(secretState)}&code=secret-code`,
    );
    const html = await response.text();

    expect(response.status).toBe(400);
    expect(html).not.toContain(secretState);
    expect(html).not.toContain("secret-code");
    expect(warn).toHaveBeenCalledWith(
      "[dashframe] connector OAuth callback rejected: state-mismatch",
    );
    warn.mockRestore();
  });
});
