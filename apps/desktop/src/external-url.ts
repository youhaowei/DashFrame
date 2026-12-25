const CURSOR_INSTALL_LINK = "cursor://anysphere.cursor-deeplink/mcp/install?";

/**
 * Policy for links the renderer asks to open in a new window (`target="_blank"`
 * anchors and `window.open`). Main never creates a second in-app window for
 * them; an allowed URL goes to the system browser instead.
 *
 * Only plain `https:` URLs without embedded credentials qualify: every
 * legitimate external link in the app (source repository, Google sign-in) is
 * https, and anything else (`http:`, `file:`, `javascript:`, `data:`, custom
 * schemes that launch other apps) is refused. The one exception is Cursor's
 * link for adding an MCP server, which Cursor asks its user to confirm.
 *
 * @returns The normalized URL to hand to `shell.openExternal`, or null.
 */
export function parseExternalLinkUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (value.startsWith(CURSOR_INSTALL_LINK)) return url.href;
  if (url.protocol !== "https:" || url.username || url.password) return null;
  return url.href;
}
