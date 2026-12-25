import { localFileConnector } from "@dashframe/connector-local";
import {
  REFETCHABLE_SOURCE_KINDS,
  type ConnectorCatalogEntry,
} from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";

import { getConnectorCatalog, LOCAL_CATALOG_ENTRY } from "./connector-catalog";

describe("LOCAL_CATALOG_ENTRY drift guard", () => {
  it("matches the real localFileConnector static metadata", () => {
    expect(LOCAL_CATALOG_ENTRY.id).toBe(localFileConnector.id);
    expect(LOCAL_CATALOG_ENTRY.name).toBe(localFileConnector.name);
    expect(LOCAL_CATALOG_ENTRY.description).toBe(
      localFileConnector.description,
    );
    expect(LOCAL_CATALOG_ENTRY.icon).toBe(localFileConnector.icon);
    expect(LOCAL_CATALOG_ENTRY.accept).toBe(localFileConnector.accept);
    expect(LOCAL_CATALOG_ENTRY.maxSizeMB).toBe(localFileConnector.maxSizeMB);
    expect(LOCAL_CATALOG_ENTRY.maxTableMB).toBe(localFileConnector.maxTableMB);
    expect(LOCAL_CATALOG_ENTRY.helperText).toBe(localFileConnector.helperText);
    expect(LOCAL_CATALOG_ENTRY.sourceType).toBe(localFileConnector.sourceType);
    expect(LOCAL_CATALOG_ENTRY.formFields).toEqual(
      localFileConnector.getFormFields(),
    );
  });
});

it("lets exactly the remote connectors clear their cached data", async () => {
  const entries = await getConnectorCatalog({
    getServerEndpoint: () => "http://127.0.0.1:4000",
  });
  expect(
    entries
      .filter(({ sourceType }) => sourceType === "remote-api")
      .map(({ id }) => id)
      .sort(),
  ).toEqual([...REFETCHABLE_SOURCE_KINDS]);
});

it("offers smaller files on a shared host", async () => {
  const local = async (workspaceOwnerId?: string) =>
    (
      await getConnectorCatalog({
        getServerEndpoint: () => "http://127.0.0.1:4000",
        workspaceOwnerId,
      })
    ).find(({ id }) => id === "local");
  expect(await local("owner")).toMatchObject({
    maxSizeMB: 16,
    maxTableMB: 100,
  });
  expect(await local()).toMatchObject({ maxSizeMB: 200, maxTableMB: 250 });
});

describe("connector catalog OAuth availability", () => {
  const googleAnalytics = (entries: ConnectorCatalogEntry[]) =>
    entries.find(({ id }) => id === "googleAnalytics");

  it("marks Google Analytics unavailable when no OAuth client is configured", async () => {
    const entries = await getConnectorCatalog({
      getServerEndpoint: () => "http://127.0.0.1:4000",
    });

    expect(googleAnalytics(entries)?.unavailableReason).toMatch(
      /Google sign-in isn't set up on this server/,
    );
    for (const entry of entries.filter(({ authKind }) => authKind !== "oauth"))
      expect(entry).not.toHaveProperty("unavailableReason");
  });

  it("leaves Google Analytics available when an OAuth client is configured", async () => {
    const entries = await getConnectorCatalog({
      googleOAuth: { clientId: "client", clientSecret: "secret" },
      getServerEndpoint: () => "http://127.0.0.1:4000",
    });

    expect(googleAnalytics(entries)).not.toHaveProperty("unavailableReason");
  });

  it("marks Google Analytics unavailable on a public host with no redirect base", async () => {
    const googleOAuth = { clientId: "client", clientSecret: "secret" };
    const getServerEndpoint = () => "https://dashframe.example";

    expect(
      googleAnalytics(
        await getConnectorCatalog({ googleOAuth, getServerEndpoint }),
      )?.unavailableReason,
    ).toMatch(/DASHFRAME_OAUTH_REDIRECT_BASE/);
    expect(
      googleAnalytics(
        await getConnectorCatalog({
          googleOAuth: {
            ...googleOAuth,
            redirectBase: "https://dashframe.example",
          },
          getServerEndpoint,
        }),
      ),
    ).not.toHaveProperty("unavailableReason");
  });
});
