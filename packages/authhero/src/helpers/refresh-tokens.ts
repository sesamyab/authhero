import { DataAdapters, RefreshToken } from "@authhero/adapter-interfaces";
import { safeCompare } from "../utils/safe-compare";
import {
  hashRefreshTokenSecret,
  isLegacyRefreshTokenAccepted,
  parseRefreshToken,
} from "../utils/refresh-token-format";

/**
 * Whether the client authentication sent along with a refresh token is
 * acceptable. Shared by the `refresh_token` grant and `POST /oauth/revoke`, so
 * that a client that can use its refresh token can also revoke it.
 */
export function isRefreshTokenClientAccepted(
  client: { client_secret?: string | undefined },
  presentedSecret: string | undefined,
): boolean {
  if (!presentedSecret || !client.client_secret) return true;
  return safeCompare(client.client_secret, presentedSecret);
}

/**
 * Resolve the row behind a refresh token presented on the wire, in either the
 * `rt_<lookup>.<secret>` format or the legacy id-only format (back-compat
 * window only). Returns null unless the secret part matches.
 *
 * The row may be revoked, rotated, expired or issued to another client: each
 * caller decides what that means.
 */
export async function findPresentedRefreshToken(
  data: Pick<DataAdapters, "refreshTokens">,
  tenantId: string,
  wireToken: string,
): Promise<RefreshToken | null> {
  const parsed = parseRefreshToken(wireToken);

  if (parsed.kind === "legacy") {
    return isLegacyRefreshTokenAccepted()
      ? data.refreshTokens.get(tenantId, parsed.id)
      : null;
  }

  // Hashed whether or not a row is found, so both cases do the same work.
  const [candidate, presentedHash] = await Promise.all([
    data.refreshTokens.getByLookup(tenantId, parsed.lookup),
    hashRefreshTokenSecret(parsed.secret),
  ]);
  return candidate?.token_hash &&
    safeCompare(presentedHash, candidate.token_hash)
    ? candidate
    : null;
}

/**
 * Revoke a refresh token together with every token in its rotation family.
 * `token` may be any member, including a rotated, expired or revoked one.
 *
 * `revokeFamily` matches on `family_id`, which rows minted before that column
 * existed do not carry. Such a row is the root of its own family: tokens
 * rotated from it have its id as their `family_id`. It is revoked by id, and
 * that has to come before the sweep. A refresh writes the child and then
 * re-reads its parent, so a child the sweep is too early to see is revoked by
 * the refresh itself, provided the parent is already revoked by then.
 *
 * Returns the number of tokens revoked.
 */
export async function revokeRefreshTokenFamily(
  data: Pick<DataAdapters, "refreshTokens">,
  tenantId: string,
  token: RefreshToken,
): Promise<number> {
  const revoked_at = new Date().toISOString();
  const familyId = token.family_id ?? token.id;
  let revoked = 0;

  const root =
    token.id === familyId
      ? token
      : await data.refreshTokens.get(tenantId, familyId);
  if (
    root &&
    !root.family_id &&
    !root.revoked_at &&
    root.client_id === token.client_id
  ) {
    if (await data.refreshTokens.update(tenantId, root.id, { revoked_at })) {
      revoked++;
    }
  }

  const swept = await data.refreshTokens.revokeFamily(
    tenantId,
    familyId,
    revoked_at,
  );
  revoked += swept;

  // Not every adapter sweeps atomically: a refresh running alongside may have
  // written a child behind the first sweep, before its parent was revoked. Now
  // that the parent is, no further child can slip through, so one more sweep
  // settles it.
  if (swept > 0) {
    revoked += await data.refreshTokens.revokeFamily(
      tenantId,
      familyId,
      revoked_at,
    );
  }

  return revoked;
}
