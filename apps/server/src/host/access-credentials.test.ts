import { describe, expect, it } from "vite-plus/test";

import {
  credentialName,
  getAccessCapabilities,
  getAccessConnectionInfo,
} from "./access-credentials";
import type { HostContext } from "./context";

const store = {
  issue: async () => ({}),
  list: async () => [],
  revoke: async () => true,
};

function context(overrides: Partial<HostContext>): HostContext {
  return {
    principal: { kind: "user", userId: "local-user" },
    ...overrides,
  } as unknown as HostContext;
}

describe("credentialName", () => {
  it("labels a draft with its access key's name and never fails the draft", async () => {
    const named = (list: () => Promise<unknown>) =>
      credentialName(
        context({
          principal: { kind: "service", credentialId: "k" },
          accessCredentials: {
            ...store,
            list,
          } as unknown as HostContext["accessCredentials"],
        }),
      );
    expect(await named(async () => [{ id: "k", name: "Nightly bot" }])).toBe(
      "Nightly bot",
    );
    expect(
      await named(async () => {
        throw new Error("vault unavailable");
      }),
    ).toBeUndefined();
  });
});

describe("getAccessCapabilities", () => {
  it("lets the owner manage credentials when the host has a secret key", async () => {
    expect(
      await getAccessCapabilities(
        context({
          accessCredentials:
            store as unknown as HostContext["accessCredentials"],
        }),
      ),
    ).toEqual({ canManageCredentials: true });
  });

  it("tells a non-owner they are not the owner once the host has a key", async () => {
    expect(
      await getAccessCapabilities(
        context({
          principal: { kind: "user", userId: "someone-else" },
          accessCredentials:
            store as unknown as HostContext["accessCredentials"],
        } as Partial<HostContext>),
      ),
    ).toEqual({ canManageCredentials: false, unavailableReason: "not-owner" });
  });

  // An unprotected loopback host serves everyone as an anonymous user; the
  // missing key is still the fact that blocks credentials and sign-ins.
  it("reports the missing key before ownership", async () => {
    expect(
      await getAccessCapabilities(
        context({
          principal: { kind: "user", userId: "loopback-anonymous" },
        } as Partial<HostContext>),
      ),
    ).toEqual({
      canManageCredentials: false,
      unavailableReason: "no-secret-key",
    });
  });

  it("names the missing host token when a keyed loopback host serves anonymously", async () => {
    expect(
      await getAccessCapabilities(
        context({
          principal: { kind: "user", userId: "loopback-anonymous" },
          accessCredentials:
            store as unknown as HostContext["accessCredentials"],
        } as Partial<HostContext>),
      ),
    ).toEqual({
      canManageCredentials: false,
      unavailableReason: "no-host-token",
    });
  });
});

describe("getAccessConnectionInfo", () => {
  // The setup dead end: this host has no secret key, and needs none.
  it("gives an anonymous loopback user the address without a secret key", async () => {
    const accessConnectionInfo = {
      endpoint: "http://127.0.0.1:4000/mcp",
      authentication: "none" as const,
    };
    expect(
      await getAccessConnectionInfo(
        context({
          principal: { kind: "user", userId: "loopback-anonymous" },
          accessConnectionInfo,
        } as Partial<HostContext>),
      ),
    ).toEqual(accessConnectionInfo);
  });
});
