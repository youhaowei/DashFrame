import { describe, expect, it } from "vite-plus/test";

import { credentialName, getAccessConnectionInfo } from "./access-credentials";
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
