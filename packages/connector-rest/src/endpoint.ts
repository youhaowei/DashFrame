import { restFailure } from "./failures.js";
import { isPrivateHost } from "./private-host.js";

/** Query parameters that commonly carry a credential, without separators. */
const CREDENTIAL_PARAMETERS = new Set([
  "key",
  "apikey",
  "accesskey",
  "authkey",
  "subscriptionkey",
  "token",
  "apitoken",
  "accesstoken",
  "authtoken",
  "auth",
  "appid",
  "secret",
  "clientsecret",
  "password",
  "sig",
  "signature",
]);

const isCredential = (name: string) =>
  CREDENTIAL_PARAMETERS.has(name.toLowerCase().replace(/[-_]/g, ""));

/** Parses the address, or throws the message to show under its field. */
export function parseEndpoint(value: unknown): URL {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new Error("Address is required.");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error("Enter a full address that starts with https://.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error("Enter a full address that starts with https://.");
  // Settings are stored and shown as plain text, so a key must not get in.
  if (
    url.username ||
    url.password ||
    [...url.searchParams.keys()].some(isCredential)
  )
    throw new Error(
      "This address contains a key or password, which DashFrame would store as plain text. Use an address that works without one.",
    );
  if (isPrivateHost(url.hostname))
    throw new Error(
      "This address is on a private network. DashFrame can only read public addresses.",
    );
  url.hash = "";
  return url;
}

/** What to call the data at this address, such as `users` for `/v1/users`. */
export function endpointName(url: URL): string {
  const last = url.pathname.split("/").filter(Boolean).at(-1);
  if (!last) return url.hostname;
  try {
    return decodeURIComponent(last).replace(/\.json$/i, "") || url.hostname;
  } catch {
    return last;
  }
}

/** Resolves an address the server sent, which may be relative or malformed. */
export function resolveUrl(value: string, base: URL): URL {
  try {
    return new URL(value, base);
  } catch (error) {
    throw restFailure("REST_ERROR_RESPONSE", error);
  }
}
