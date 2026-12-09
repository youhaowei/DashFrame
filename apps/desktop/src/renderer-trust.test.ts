import { describe, expect, it } from "vite-plus/test";

import {
  assertTrustedRendererUrl,
  isTrustedRendererUrl,
  rendererCorsOrigins,
} from "./renderer-trust";

const productionFile = "/Applications/DashFrame/renderer/index.html";

describe("desktop renderer trust", () => {
  const developmentUrl = "https://localhost:5173".replace("https", "http");

  it("accepts routes on the configured development origin", () => {
    expect(
      isTrustedRendererUrl(`${developmentUrl}/data-sources/example`, {
        dev: true,
        devUrl: developmentUrl,
        productionFile,
      }),
    ).toBe(true);
  });

  it("rejects hostile and origin-confusion development URLs", () => {
    const options = {
      dev: true,
      devUrl: developmentUrl,
      productionFile,
    };
    expect(isTrustedRendererUrl("https://attacker.example", options)).toBe(
      false,
    );
    expect(
      isTrustedRendererUrl(`${developmentUrl}.attacker.example`, options),
    ).toBe(false);
    expect(isTrustedRendererUrl(undefined, options)).toBe(false);
  });

  it("accepts only the packaged renderer file in production", () => {
    const options = {
      dev: false,
      devUrl: developmentUrl,
      productionFile,
    };
    expect(
      isTrustedRendererUrl(
        "file:///Applications/DashFrame/renderer/index.html#/data-sources/example",
        options,
      ),
    ).toBe(true);
    expect(
      isTrustedRendererUrl(
        "file:///Applications/DashFrame/renderer/other.html",
        options,
      ),
    ).toBe(false);
    expect(
      isTrustedRendererUrl(
        "file://attacker.example/Applications/DashFrame/renderer/index.html",
        options,
      ),
    ).toBe(false);
  });

  it("fails closed for a missing sender frame", () => {
    expect(() =>
      assertTrustedRendererUrl(undefined, {
        dev: false,
        devUrl: developmentUrl,
        productionFile,
      }),
    ).toThrow("Untrusted desktop renderer");
  });

  it("allows both file:// origin spellings only for the packaged renderer", () => {
    // Chromium sends Origin: null on fetch but Origin: file:// on a WebSocket
    // upgrade from a file:// page; missing either hangs the packaged app.
    expect(rendererCorsOrigins({ dev: false, devUrl: developmentUrl })).toEqual(
      ["null", "file://"],
    );
    expect(
      rendererCorsOrigins({ dev: true, devUrl: `${developmentUrl}/path` }),
    ).toEqual([developmentUrl]);
  });
});
