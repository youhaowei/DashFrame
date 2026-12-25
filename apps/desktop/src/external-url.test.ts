/* oxlint-disable sonarjs/code-eval -- Security test file: rejected URLs are test fixtures */
import { describe, expect, it } from "vite-plus/test";

import { parseExternalLinkUrl } from "./external-url";

describe("parseExternalLinkUrl", () => {
  it("allows an https link", () => {
    expect(parseExternalLinkUrl("https://github.com/youhaowei/dashframe")).toBe(
      "https://github.com/youhaowei/dashframe",
    );
  });

  it("allows Cursor's link for adding an MCP server", () => {
    const link =
      "cursor://anysphere.cursor-deeplink/mcp/install?name=dashframe&config=e30%3D";
    expect(parseExternalLinkUrl(link)).toBe(link);
  });

  it.each([
    "cursor://anysphere.cursor-deeplink/command?text=rm",
    "http://example.com/",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vscode://file/etc/passwd",
    "https://user:secret@example.com/",
    "https://user@example.com/",
    "https://:secret@example.com/",
    "not a url",
    "",
  ])("refuses %s", (url) => {
    expect(parseExternalLinkUrl(url)).toBeNull();
  });
});
