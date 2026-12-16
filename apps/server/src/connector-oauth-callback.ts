import { createHash } from "node:crypto";
import type { ApplicationOperations } from "./host/application";
import type { Context } from "hono";

import type {
  ConnectorSetupSessionDto,
  PublicConnectorSetupResumeDto,
} from "./host/connector-setup";
import { connectorSetupGateCode } from "./host/connector-setup";

/**
 * Turns a web app route (`/data-sources`) into the href a browser page links
 * to. Servers build it from their own configuration — a validated public
 * origin or the origin they serve the app on — never from the request, so a
 * callback URL cannot steer where the page sends the user.
 */
export type WebAppHref = (route: string) => string;

// A popup that still has its opener closes itself once sign-in succeeded,
// handing focus back to the app. Never close unconditionally: an embedded
// browser lets any page close its tab, and a same-tab sign-in would take the
// app with it. The web app detaches the opener and Google's COOP severs it, so
// today this mostly falls through to the link back.
const CLOSE_SCRIPT = "if(window.opener)window.close();";
const CLOSE_SCRIPT_HASH = `'sha256-${createHash("sha256").update(CLOSE_SCRIPT).digest("base64")}'`;

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (ch) => HTML_ESCAPES[ch]!);
}

// Mirrors the stdui neutral tokens (`@wystack/ui-core` tokens.css); this page
// is served without the app's stylesheet.
const PAGE_STYLE = `:root{color-scheme:light dark;--canvas:oklch(0.95 0.006 70);--panel:oklch(1 0 0);--fg:oklch(0.145 0 0);--fg-subtle:oklch(0.5 0 0);--primary:oklch(0.205 0 0);--primary-fg:oklch(0.985 0 0);--ring:oklch(0.708 0 0);--shadow:0 0 0 1px oklch(0 0 0/3%),0 1px 2px oklch(0 0 0/4%),0 4px 8px oklch(0 0 0/3%),0 8px 16px oklch(0 0 0/2%)}@media (prefers-color-scheme:dark){:root{--canvas:oklch(0.18 0.005 250);--panel:oklch(0.145 0 0);--fg:oklch(0.985 0 0);--fg-subtle:oklch(0.708 0 0);--primary:oklch(0.922 0 0);--primary-fg:oklch(0.205 0 0);--ring:oklch(0.556 0 0);--shadow:0 0 0 1px oklch(1 0 0/8%),0 1px 2px oklch(0 0 0/30%),0 3px 6px oklch(0 0 0/25%),0 6px 12px oklch(0 0 0/20%)}}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;background:var(--canvas);color:var(--fg);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}main{width:100%;max-width:26rem;padding:24px;border-radius:10px;background:var(--panel);box-shadow:var(--shadow)}h1{margin:0 0 8px;font-size:16px;line-height:1.3;font-weight:600}p{margin:0;color:var(--fg-subtle)}a{display:inline-block;margin-top:20px;padding:6px 12px;border-radius:6px;background:var(--primary);color:var(--primary-fg);font-weight:500;text-decoration:none}a:hover{opacity:.9}a:focus-visible{outline:2px solid var(--ring);outline-offset:2px}`;

function secureHtml(
  c: Context,
  title: string,
  message: string,
  status = 200,
  options: {
    link?: { href: string; label: string };
    closePopup?: boolean;
  } = {},
) {
  const { link, closePopup = false } = options;
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  c.header(
    "Content-Security-Policy",
    `default-src 'none'; style-src 'unsafe-inline'; script-src ${closePopup ? CLOSE_SCRIPT_HASH : "'none'"}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  );
  const linkHtml = link
    ? `<a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a>`
    : "";
  const scriptHtml = closePopup ? `<script>${CLOSE_SCRIPT}</script>` : "";
  return c.html(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title><style>${PAGE_STYLE}</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${linkHtml}</main>${scriptHtml}</body></html>`,
    status as 200,
  );
}

/**
 * `appHref` points at this server's web app. A sign-in that ran in the app's
 * own tab has no window to close, so every outcome links back into the app; a
 * server with no web app (desktop) leaves it unset and the page only asks the
 * user to return.
 */
export async function handleConnectorOAuthCallback(
  c: Context,
  app: ApplicationOperations,
  appHref?: WebAppHref,
) {
  const state = c.req.query("state") ?? "";
  const code = c.req.query("code");
  const oauthError = c.req.query("error");
  const backToSources = appHref
    ? { href: appHref("/data-sources"), label: "Back to data sources" }
    : undefined;
  try {
    const call = await app.execute("completeConnectorOAuth", {
      state,
      code,
      oauthError,
    });
    const result = call as ConnectorSetupSessionDto;
    if (result.state === "connected") {
      return secureHtml(
        c,
        "Google Analytics connected",
        appHref
          ? "Your data source is ready. Open it in DashFrame, or close this window."
          : "You can close this window and return to DashFrame.",
        200,
        {
          closePopup: true,
          link:
            appHref && result.dataSourceId
              ? {
                  href: appHref(
                    `/data-sources/${encodeURIComponent(result.dataSourceId)}`,
                  ),
                  label: "Open data source",
                }
              : backToSources,
        },
      );
    }
    if (result.state === "awaiting-user-auth") {
      return secureHtml(
        c,
        "Authorization needs to restart",
        "Return to DashFrame and use the original resume link to sign in again.",
        409,
        { link: backToSources },
      );
    }
    if (result.state === "expired") {
      console.warn(
        "[dashframe] connector OAuth callback rejected: session-expired",
      );
    }
    return secureHtml(
      c,
      "Connection could not be completed",
      "Return to DashFrame to review the setup status.",
      400,
      { link: backToSources },
    );
  } catch (error) {
    // Never log the request URL, state, code, or session id.
    console.warn(
      `[dashframe] connector OAuth callback rejected: ${connectorSetupGateCode(error)}`,
    );
    return secureHtml(
      c,
      "Connection could not be completed",
      "Return to DashFrame and start connector setup again.",
      400,
      { link: backToSources },
    );
  }
}

export async function handleConnectorSetupResume(
  c: Context,
  app: ApplicationOperations,
) {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  try {
    // Resuming means handing back a working authorize URL, which rotates the
    // state nonce. That is a write, so this calls the mutation rather than the
    // read-only query.
    const call = await app.execute("reissueConnectorSetupResume", {
      sessionId: c.req.param("sessionId"),
    });
    return c.json(call as PublicConnectorSetupResumeDto);
  } catch {
    return c.json({ error: "Connector setup session is unavailable" }, 404);
  }
}

export async function handleConnectorResumeLanding(
  c: Context,
  app: ApplicationOperations,
) {
  const sessionId = c.req.query("resumeConnector");
  if (!sessionId) {
    return secureHtml(c, "DashFrame", "Open DashFrame to continue.", 404);
  }

  try {
    const call = await app.execute("reissueConnectorSetupResume", {
      sessionId,
    });
    const result = call as PublicConnectorSetupResumeDto;
    if (result.state === "awaiting-user-auth" && result.authorizeUrl) {
      c.header("Cache-Control", "no-store");
      c.header("Referrer-Policy", "no-referrer");
      return c.redirect(result.authorizeUrl);
    }
    if (result.state === "connected") {
      return secureHtml(
        c,
        "Google Analytics connected",
        "This setup is already complete. You can close this window.",
      );
    }
    return secureHtml(
      c,
      "Connector setup unavailable",
      "Return to DashFrame and start connector setup again.",
      410,
    );
  } catch {
    return secureHtml(
      c,
      "Connector setup unavailable",
      "Return to DashFrame and start connector setup again.",
      404,
    );
  }
}
