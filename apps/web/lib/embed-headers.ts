export const embedPath =
  /^\/embed\/dashboards\/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i;

export function embedOrigins(value = "") {
  if (!value.trim()) return [];
  return value.split(",").map((entry) => {
    const origin = entry.trim();
    const url = new URL(origin);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.origin !== origin ||
      !/^([a-z0-9.-]+|\[[a-f0-9:]+\])$/.test(url.hostname)
    )
      throw new Error("Expected an exact HTTP(S) embed origin");
    return origin;
  });
}

export function applyEmbedHeaders(
  headers: Headers,
  path: string,
  origins: readonly string[],
  publicOrigin?: string,
) {
  if (!embedPath.test(path) || !origins.length) return;
  const csp = headers.get("Content-Security-Policy");
  if (!csp?.includes("frame-ancestors 'none'")) return;
  // An explicitly HTTP standalone origin cannot serve auto-upgraded bundles.
  // Never infer this exception from the incoming Host or proxy headers.
  const policy = publicOrigin?.startsWith("http:")
    ? csp.replace("upgrade-insecure-requests", "")
    : csp;
  headers.set(
    "Content-Security-Policy",
    policy.replace(
      "frame-ancestors 'none'",
      "frame-ancestors " + origins.join(" "),
    ),
  );
  headers.set("X-DashFrame-Embed-Origins", origins.join(" "));
  headers.delete("X-Frame-Options");
}
