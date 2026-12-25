/**
 * Google service-account sign-in: turns a pasted JSON key into a short-lived,
 * read-only access token.
 *
 * Uses Web Crypto rather than node:crypto so the renderer can import this
 * package for its static metadata.
 */

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const READ_ONLY_SCOPE =
  "https://www.googleapis.com/auth/cloud-platform.read-only";

export interface ServiceAccountKey {
  clientEmail: string;
  privateKey: string;
  projectId: string;
}

/**
 * Reads the fields a sign-in needs. The key's own `token_uri` is ignored: a
 * pasted key must not choose which host receives a signed assertion.
 *
 * @throws with a message that never includes any part of the key.
 */
export function parseServiceAccountKey(raw: string): ServiceAccountKey {
  let key: Record<string, unknown> | null;
  try {
    key = JSON.parse(raw) as Record<string, unknown> | null;
  } catch {
    throw new Error("The service account key is not valid JSON.");
  }
  const { type, client_email, private_key, project_id } = key ?? {};
  if (
    type !== "service_account" ||
    typeof client_email !== "string" ||
    typeof private_key !== "string" ||
    typeof project_id !== "string"
  )
    throw new Error(
      "This is not a service account key. Use the JSON file Google Cloud creates for the service account.",
    );
  return {
    clientEmail: client_email,
    privateKey: private_key,
    projectId: project_id,
  };
}

const base64Url = (value: string | ArrayBuffer) =>
  Buffer.from(value as string).toString("base64url");

async function signedAssertion(key: ServiceAccountKey, now: number) {
  const issuedAt = Math.floor(now / 1000);
  const unsigned = [
    { alg: "RS256", typ: "JWT" },
    {
      iss: key.clientEmail,
      scope: READ_ONLY_SCOPE,
      aud: TOKEN_URL,
      iat: issuedAt,
      exp: issuedAt + 3600,
    },
  ]
    .map((part) => base64Url(JSON.stringify(part)))
    .join(".");
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  let signingKey: CryptoKey;
  try {
    signingKey = await crypto.subtle.importKey(
      "pkcs8",
      Buffer.from(key.privateKey.replace(/-----[^-]+-----|\s/g, ""), "base64"),
      algorithm,
      false,
      ["sign"],
    );
  } catch {
    throw new Error("[BigQueryConnector] The private key could not be read");
  }
  const signature = await crypto.subtle.sign(
    algorithm.name,
    signingKey,
    new TextEncoder().encode(unsigned),
  );
  return `${unsigned}.${base64Url(signature)}`;
}

export async function mintAccessToken(
  key: ServiceAccountKey,
  fetchImpl: typeof fetch,
  now: number,
  signal: AbortSignal,
): Promise<string> {
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: await signedAssertion(key, now),
    }),
    redirect: "error",
    signal,
  });
  if (!response.ok)
    throw new Error(
      `[BigQueryConnector] Google sign-in failed (${response.status})`,
    );
  const { access_token } = (await response.json()) as {
    access_token?: unknown;
  };
  if (typeof access_token !== "string" || !access_token)
    throw new Error("[BigQueryConnector] Google sign-in returned no token");
  return access_token;
}
