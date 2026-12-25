import type { AccessCredentialRecord } from "@dashframe/server-core";
import type {
  AccessCapabilities,
  AccessConnectionInfo,
  AccessCredential,
} from "@dashframe/types";
import { z } from "zod";
import { LOOPBACK_ANON_USER_ID } from "../permissions";
import {
  isWorkspaceOwner,
  requireUser,
  requireWorkspaceOwner,
  type HostContext,
} from "./context";

function toDto(record: AccessCredentialRecord): AccessCredential {
  return {
    id: record.id,
    name: record.name,
    tokenPrefix: record.tokenPrefix,
    createdAt: new Date(record.createdAt).getTime(),
    revokedAt: record.revokedAt
      ? new Date(record.revokedAt).getTime()
      : undefined,
  };
}

function credentials(ctx: HostContext) {
  requireWorkspaceOwner(ctx);
  if (!ctx.accessCredentials)
    throw new Error("No secret key configured for named access credentials");
  return ctx.accessCredentials;
}

export async function getAccessCapabilities(
  ctx: HostContext,
): Promise<AccessCapabilities> {
  // The missing key comes first: it is a fact about the host, not the caller,
  // and it also stops data-source sign-ins, so every caller needs to see it.
  // (A host without the store cannot authenticate service credentials, so
  // only users ever learn it.)
  if (!ctx.accessCredentials)
    return { canManageCredentials: false, unavailableReason: "no-secret-key" };
  // A loopback host started without --token serves every caller anonymously,
  // so no one can prove ownership: the fix is the token, not another account.
  if (
    ctx.principal.kind === "user" &&
    ctx.principal.userId === LOOPBACK_ANON_USER_ID
  )
    return { canManageCredentials: false, unavailableReason: "no-host-token" };
  if (!isWorkspaceOwner(ctx))
    return { canManageCredentials: false, unavailableReason: "not-owner" };
  return { canManageCredentials: true };
}

export async function getAccessConnectionInfo(
  ctx: HostContext,
): Promise<AccessConnectionInfo> {
  // The address is not a secret, and a host without a secret key still has one:
  // a loopback host takes agents with no credential at all.
  requireUser(ctx);
  if (!ctx.accessConnectionInfo)
    throw new Error("Server endpoint is not ready");
  return ctx.accessConnectionInfo;
}

/**
 * The name the owner gave the access key this request came with, if any. The
 * name only labels a draft, so failing to read it must not fail the request.
 */
export async function credentialName(
  ctx: Pick<HostContext, "principal" | "accessCredentials">,
): Promise<string | undefined> {
  const { principal } = ctx;
  if (principal.kind !== "service" || !ctx.accessCredentials) return undefined;
  try {
    const keys = await ctx.accessCredentials.list();
    return keys.find((key) => key.id === principal.credentialId)?.name;
  } catch {
    return undefined;
  }
}

export async function listAccessCredentials(ctx: HostContext) {
  return (await credentials(ctx).list()).map(toDto);
}

export async function issueAccessCredential(
  ctx: HostContext,
  input: { name: string },
) {
  const store = credentials(ctx);
  const { name } = z
    .object({ name: z.string().trim().min(1) })
    .strict()
    .parse(input);
  const issued = await store.issue(name);
  return {
    credential: toDto(issued.credential),
    accessCredential: issued.token,
  };
}

export async function revokeAccessCredential(
  ctx: HostContext,
  input: { id: string },
) {
  const store = credentials(ctx);
  const { id } = z.object({ id: z.string().uuid() }).strict().parse(input);
  // Revoke the native subscription identity before the host credential. A failed
  // second step is safe to retry; no issued JWT regains metadata access.
  await ctx.metadata.revokeCredential(id);
  if (!(await store.revoke(id))) throw new Error("Access credential not found");
  return { ok: true as const };
}

function agentGrants(ctx: HostContext) {
  requireWorkspaceOwner(ctx);
  if (!ctx.agentGrants)
    throw new Error("Agent sign-in is available only on the hosted app");
  return ctx.agentGrants;
}

export async function listAgentGrants(ctx: HostContext) {
  return agentGrants(ctx).listAgentGrants();
}

export async function revokeAgentGrant(
  ctx: HostContext,
  input: { id: string },
) {
  const grants = agentGrants(ctx);
  const { id } = z.object({ id: z.string().uuid() }).strict().parse(input);
  await grants.revokeAgentGrant(id);
  return { ok: true as const };
}
