import { describe, expect, it } from "vite-plus/test";

import { assertGoogleAuthorizationUrl } from "./oauth-external-url";

describe("assertGoogleAuthorizationUrl", () => {
  it.each([
    "https://accounts.google.com.evil.example/o/oauth2/v2/auth",
    "https://accounts.google.com/o/oauth2/auth",
    "https://accounts.google.com/o/oauth2/v2/auth#fragment",
    "https://user:password@accounts.google.com/o/oauth2/v2/auth",
  ])("rejects a URL outside the narrow authorization boundary: %s", (url) => {
    expect(() => assertGoogleAuthorizationUrl(url)).toThrow(
      "Google authorization URL is not allowed",
    );
  });
});
