import { CREDENTIAL_CLASS } from "@dashframe/server-core";
import type { HostAuth } from "@dashframe/server/app";
import { isSecretRef, type SecretVault } from "@wystack/secret-vault";
import fs from "node:fs/promises";
import path from "node:path";

/** Sidecar marker recording the project owner's serve-token vault ref. */
export const SERVE_TOKEN_REF_FILE = "serve-token.ref";

type ServeTokenVault = Pick<SecretVault, "store" | "delete">;

/**
 * Provision this launch's serve token and become the marker's owner: store the
 * token, delete the previous launch's entry named by `serve-token.ref`, and
 * record ours, so entries do not accumulate across launches.
 *
 * Every step writes the project's vault mappings or marker, so call this only
 * while holding the project's runtime lock — pass it to `createDashframeServer`
 * as `provisionAuth`. A launch that loses the lock must never reach it.
 *
 * Returns exactly one of:
 *   - `authRef`   — vault-backed path (keychain available). The server resolves
 *                   the token from the vault; no plaintext at the server.
 *   - `authToken` — process-memory fallback (keychain unavailable). The token
 *                   lives only in memory for this launch; never written at rest.
 */
export async function provisionServeToken(
  vault: ServeTokenVault,
  projectDir: string,
  token: string,
): Promise<HostAuth> {
  let result: HostAuth;
  try {
    const authRef = await vault.store(token, {
      class: CREDENTIAL_CLASS.ServeToken,
    });
    result = { authRef };
  } catch (err) {
    // Keychain unavailable (Linux without libsecret, or the rejected
    // basic_text backend). The serve token is ephemeral — minted every launch,
    // never resolved across restarts — so degrade to a process-memory token
    // instead of failing startup. Plaintext-never-at-rest holds either way.
    console.warn(
      "[dashframe] vault unavailable for serve token; falling back to in-memory token (not at rest):",
      err,
    );
    result = { authToken: token };
  }

  // Rotation is best-effort: a failure risks one orphaned entry, not this launch.
  const markerPath = path.join(projectDir, SERVE_TOKEN_REF_FILE);
  try {
    const prior = (await fs.readFile(markerPath, "utf8")).trim();
    if (isSecretRef(prior) && prior !== result.authRef) {
      await vault.delete(prior);
    }
  } catch {
    // No prior marker (first launch) or unreadable — nothing to clean up.
  }
  try {
    if (result.authRef) {
      await fs.writeFile(markerPath, result.authRef, { mode: 0o600 });
    } else {
      await fs.rm(markerPath, { force: true });
    }
  } catch (err) {
    console.warn(
      "[dashframe] could not update serve-token marker (cleanup may orphan one entry):",
      err,
    );
  }
  return result;
}
