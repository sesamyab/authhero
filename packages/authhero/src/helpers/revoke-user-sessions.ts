import { Context } from "hono";
import {
  LogTypes,
  RefreshToken,
  Session,
  escapeLuceneValue,
} from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../types";
import { logMessage } from "./logging";
import { revokeSessionRefreshTokens } from "./revoke-session-refresh-tokens";
import { resolvePrimaryUser } from "./users";
import { sendBackchannelLogout } from "./backchannel-logout";

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;

const PER_PAGE = 100;

async function listUserSessions(
  ctx: Ctx,
  tenant_id: string,
  user_id: string,
): Promise<Session[]> {
  const all: Session[] = [];
  let page = 0;
  // Read every page before mutating anything.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const { sessions } = await ctx.env.data.sessions.list(tenant_id, {
      page,
      per_page: PER_PAGE,
      q: `user_id:${escapeLuceneValue(user_id)}`,
    });
    // Adapters that ignore `q` (DynamoDB) return the whole tenant's sessions;
    // only this user's may be ended. Paging still stops on the unfiltered
    // page size.
    all.push(...sessions.filter((session) => session.user_id === user_id));
    if (sessions.length < PER_PAGE) break;
    page++;
  }
  return all;
}

async function listUserRefreshTokens(
  ctx: Ctx,
  tenant_id: string,
  user_id: string,
): Promise<RefreshToken[]> {
  const all: RefreshToken[] = [];
  let page = 0;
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
 * End the given sessions and the refresh tokens issued under them. Returns the
 * number of refresh tokens revoked.
 */
async function revokeSessions(
  ctx: Ctx,
  tenant_id: string,
  sessions: Session[],
  revokedAt: string,
): Promise<number> {
  let revokedRefreshTokens = 0;
  for (const session of sessions) {
    // The token cascade runs even for a session that is already revoked: a
    // session revoked before the cascade existed still has live tokens, and
    // both sweeps skip rows that already carry a `revoked_at`, so this is
    // idempotent rather than a second write.
    revokedRefreshTokens += await revokeSessionRefreshTokens(
      ctx.env.data,
      tenant_id,
      session,
      revokedAt,
    );

    if (session.revoked_at) continue;
    await ctx.env.data.sessions.update(tenant_id, session.id, {
      revoked_at: revokedAt,
    });
    // Only sessions this call actually ends: one revoked earlier has already
    // been announced to its clients.
    sendBackchannelLogout(ctx, tenant_id, session);
  }
  return revokedRefreshTokens;
}

/**
 * A linked identity signs in as the user it is linked to, so the sessions and
 * refresh tokens of those sign-ins belong to that user. End the ones made
 * through the identity's connection; the user's other sign-ins stay.
 */
async function revokeLinkedIdentitySignIns(
  ctx: Ctx,
  tenant_id: string,
  user_id: string,
  revokedAt: string,
): Promise<void> {
  const identity = await ctx.env.data.users.get(tenant_id, user_id);
  if (!identity?.linked_to || !identity.connection) return;
  const connection = identity.connection;
  const primary = await resolvePrimaryUser(
    ctx.env.data.users,
    tenant_id,
    identity,
  );
  if (primary.user_id === identity.user_id) return;

  const [sessions, refreshTokens] = await Promise.all([
    listUserSessions(ctx, tenant_id, primary.user_id),
    listUserRefreshTokens(ctx, tenant_id, primary.user_id),
  ]);

  // The connection a sign-in went through is recorded on its login session.
  // Refresh tokens also carry it, except rows minted before that column.
  const loginSessionConnections = new Map<string, string | undefined>();
  const loginSessionConnection = async (
    login_session_id: string | undefined,
  ): Promise<string | undefined> => {
    if (!login_session_id) return undefined;
    if (!loginSessionConnections.has(login_session_id)) {
      const loginSession = await ctx.env.data.loginSessions.get(
        tenant_id,
        login_session_id,
      );
      loginSessionConnections.set(
        login_session_id,
        loginSession?.auth_connection,
      );
    }
    return loginSessionConnections.get(login_session_id);
  };

  const matchingTokens: RefreshToken[] = [];
  for (const token of refreshTokens) {
    const tokenConnection =
      token.auth_connection ?? (await loginSessionConnection(token.login_id));
    if (tokenConnection === connection) matchingTokens.push(token);
  }

  // A session is ended when it started through the connection, or when it
  // holds a refresh token that was issued for it.
  const tokenSessionIds = new Set(
    matchingTokens.flatMap((token) =>
      token.session_id ? [token.session_id] : [],
    ),
  );
  const matchingSessions: Session[] = [];
  for (const session of sessions) {
    if (
      tokenSessionIds.has(session.id) ||
      (await loginSessionConnection(session.login_session_id)) === connection
    ) {
      matchingSessions.push(session);
    }
  }

  let revokedRefreshTokens = 0;
  for (const token of matchingTokens) {
    if (token.revoked_at) continue;
    await ctx.env.data.refreshTokens.update(tenant_id, token.id, {
      revoked_at: revokedAt,
    });
    revokedRefreshTokens++;
  }
  revokedRefreshTokens += await revokeSessions(
    ctx,
    tenant_id,
    matchingSessions,
    revokedAt,
  );

  if (revokedRefreshTokens > 0 || matchingSessions.length > 0) {
    logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_REVOCATION,
      description: `Revoked ${matchingSessions.length} session(s) and ${revokedRefreshTokens} refresh token(s) of ${primary.user_id} made through the linked identity ${identity.user_id}`,
      userId: primary.user_id,
      targetType: "user",
      targetId: primary.user_id,
      connection,
    });
  }
}

/**
 * Revoke all of a user's sessions and the refresh tokens issued under them,
 * notifying each session's clients through back-channel logout. Used when a
 * user is blocked — Auth0 terminates a user's sessions on block — when a user
 * is deleted, and by SCIM deactivation and deletion (#1191).
 *
 * When the user is a linked identity, the sign-ins made with it belong to the
 * user it is linked to; those made through the identity's connection are
 * ended as well.
 *
 * Returns the number of refresh tokens revoked for the user itself. Sessions
 * are gathered up front (across pages) before any mutation, so revoking in
 * place cannot interfere with pagination.
 */
export async function revokeUserSessions(
  ctx: Ctx,
  tenant_id: string,
  user_id: string,
): Promise<number> {
  const revokedAt = new Date().toISOString();

  const allSessions = await listUserSessions(ctx, tenant_id, user_id);
  const revokedRefreshTokens = await revokeSessions(
    ctx,
    tenant_id,
    allSessions,
    revokedAt,
  );

  if (revokedRefreshTokens > 0 || allSessions.length > 0) {
    logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_REVOCATION,
      description: `Revoked ${allSessions.length} session(s) and ${revokedRefreshTokens} refresh token(s) of the user`,
      userId: user_id,
      targetType: "user",
      targetId: user_id,
    });
  }

  await revokeLinkedIdentitySignIns(ctx, tenant_id, user_id, revokedAt);

  return revokedRefreshTokens;
}

async function listLinkedUserIds(
  ctx: Ctx,
  tenant_id: string,
  user_id: string,
): Promise<string[]> {
  const ids = new Set<string>();

  // The user's hydrated identities name every linked identity on all
  // adapters. drizzle's `users.list` never returns linked users, so the
  // `linked_to` query below finds nothing there.
  const user = await ctx.env.data.users.get(tenant_id, user_id);
  for (const identity of user?.identities ?? []) {
    const identityUserId = `${identity.provider}|${identity.user_id}`;
    if (identityUserId !== user_id) ids.add(identityUserId);
  }

  // Also by `linked_to`, which names the stored ids exactly. An id that the
  // identities reconstruct wrongly only finds no sessions.
  let page = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const { users } = await ctx.env.data.users.list(tenant_id, {
      page,
      per_page: PER_PAGE,
      q: `linked_to:${escapeLuceneValue(user_id)}`,
    });
    // Adapters that ignore `q` return every user; keep only the linked ones.
    for (const linked of users) {
      if (linked.linked_to === user_id) ids.add(linked.user_id);
    }
    if (users.length < PER_PAGE) break;
    page++;
  }
  return [...ids];
}

/**
 * Revoke the sessions of an account that is about to be deleted: the user's
 * own and those of every identity linked to it. Deleting the user unlinks
 * those identities, so a session one of them still holds would otherwise
 * live on for a standalone user. Each ended session is announced through
 * back-channel logout. Call it after the deletion was approved and before it
 * is committed.
 */
export async function revokeAccountSessions(
  ctx: Ctx,
  tenant_id: string,
  user_id: string,
): Promise<void> {
  await revokeUserSessions(ctx, tenant_id, user_id);
  for (const linkedUserId of await listLinkedUserIds(ctx, tenant_id, user_id)) {
    await revokeUserSessions(ctx, tenant_id, linkedUserId);
  }
}
