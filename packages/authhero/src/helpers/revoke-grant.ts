import { Context } from "hono";
import {
  Grant,
  LogTypes,
  RefreshToken,
  escapeLuceneValue,
} from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../types";
import { logMessage } from "./logging";

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;

const PER_PAGE = 100;

async function listUserRefreshTokens(
  ctx: Ctx,
  tenant_id: string,
  user_id: string,
): Promise<RefreshToken[]> {
  const all: RefreshToken[] = [];
  let page = 0;
  // Read every page before mutating anything.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const { refresh_tokens } = await ctx.env.data.refreshTokens.list(
      tenant_id,
      { page, per_page: PER_PAGE, user_id },
    );
    all.push(...refresh_tokens);
    if (refresh_tokens.length < PER_PAGE) break;
    page++;
  }
  return all;
}

/**
 * Soft-revoke every refresh token a user holds for one client. This is what
 * makes revoking a grant take effect: without it the client keeps minting
 * access tokens from a refresh token issued under the consent that was just
 * withdrawn.
 *
 * Access tokens already issued are JWTs and stay valid until they expire.
 *
 * Returns the number of refresh tokens revoked.
 */
export async function revokeClientRefreshTokens(
  ctx: Ctx,
  tenant_id: string,
  user_id: string,
  client_id: string,
  revokedAt: string = new Date().toISOString(),
): Promise<number> {
  const tokens = await listUserRefreshTokens(ctx, tenant_id, user_id);
  let revoked = 0;
  for (const token of tokens) {
    if (token.client_id !== client_id || token.revoked_at) continue;
    await ctx.env.data.refreshTokens.update(tenant_id, token.id, {
      revoked_at: revokedAt,
    });
    revoked++;
  }
  return revoked;
}

/**
 * Remove a grant and revoke the refresh tokens the user holds for the
 * grant's client, so the client cannot keep using the withdrawn consent.
 *
 * The tokens are revoked before the grant is removed, so a failure leaves the
 * grant in place and the revocation can be retried (already revoked tokens are
 * skipped). A second sweep after the removal catches a refresh token minted
 * between the two steps by a flow that had already passed the consent gate.
 *
 * Returns false when the grant could not be removed (it was already gone).
 */
export async function revokeGrant(
  ctx: Ctx,
  tenant_id: string,
  grant: Grant,
): Promise<boolean> {
  if (!ctx.env.data.grants) return false;
  let revokedRefreshTokens = await revokeClientRefreshTokens(
    ctx,
    tenant_id,
    grant.user_id,
    grant.clientID,
  );

  const removed = await ctx.env.data.grants.remove(tenant_id, grant.id);
  if (!removed) return false;

  revokedRefreshTokens += await revokeClientRefreshTokens(
    ctx,
    tenant_id,
    grant.user_id,
    grant.clientID,
  );

  logMessage(ctx, tenant_id, {
    type: LogTypes.SUCCESS_REVOCATION,
    description: `Revoked the grant for ${grant.clientID} and ${revokedRefreshTokens} refresh token(s)`,
    userId: grant.user_id,
    targetType: "user",
    targetId: grant.user_id,
  });

  return true;
}

/**
 * List every grant a user has given. The id goes through the `q` grammar
 * escaped, and results are filtered on the exact id as well, so a user id that
 * looks like query syntax cannot pull in another user's grants.
 */
export async function listUserGrants(
  ctx: Ctx,
  tenant_id: string,
  user_id: string,
): Promise<Grant[]> {
  if (!ctx.env.data.grants) return [];
  const all: Grant[] = [];
  let page = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const { grants } = await ctx.env.data.grants.list(tenant_id, {
      page,
      per_page: PER_PAGE,
      q: `user_id:${escapeLuceneValue(user_id)}`,
    });
    all.push(...grants.filter((grant) => grant.user_id === user_id));
    if (grants.length < PER_PAGE) break;
    page++;
  }
  return all;
}

/**
 * Remove every grant a user has given and revoke the refresh tokens each
 * granted client holds. Returns the number of grants removed.
 */
export async function revokeUserGrants(
  ctx: Ctx,
  tenant_id: string,
  user_id: string,
): Promise<number> {
  const grants = await listUserGrants(ctx, tenant_id, user_id);
  let removed = 0;
  for (const grant of grants) {
    if (await revokeGrant(ctx, tenant_id, grant)) removed++;
  }
  return removed;
}
