import { Context } from "hono";
import {
  LoginSession,
  Session,
  SessionImpersonation,
  User,
} from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../types";
import { ImpersonationContext } from "../types/Variables";
import { JSONHTTPException } from "../errors/json-http-exception";
import { readLoginSessionData } from "../state-machines/login-session";
import { resolvePrimaryUser } from "./users";

/**
 * How impersonation works across a login:
 *
 *  - The browser session and the login session keep belonging to the user who
 *    signed in. Nothing in the browser turns into the other user.
 *  - The login session's context records who acts as whom, so the code
 *    exchange, a later request, can still tell.
 *  - Only the code and tokens of that login name the other user. They carry
 *    an `act` claim, last at most an hour and never include a refresh token.
 *  - The browser session notes which client got such tokens. That client can't
 *    renew silently, since the answer would be the session's own user.
 */

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;

export const IMPERSONATION_PERMISSION = "users:impersonate";

/** Tokens issued for an impersonated user never last longer than this. */
export const IMPERSONATION_TOKEN_LIFETIME_SECONDS = 3600;

/** Whether the user may act as other users of the tenant. */
export async function canImpersonate(
  ctx: Ctx,
  tenantId: string,
  user: User,
): Promise<boolean> {
  if (user.blocked) return false;
  const permissions = await ctx.env.data.userPermissions.list(
    tenantId,
    user.user_id,
    undefined,
    "", // tenant-level only; org-scoped grants must not apply here
  );
  return permissions.some(
    (permission) => permission.permission_name === IMPERSONATION_PERMISSION,
  );
}

export function impersonationContext(
  impersonator: User,
  user: User,
): ImpersonationContext {
  return {
    impersonator: { user_id: impersonator.user_id, email: impersonator.email },
    user: { user_id: user.user_id, email: user.email },
  };
}

/** The impersonation a login session records, for its log entries. */
export function loginSessionImpersonation(
  loginSession: Pick<LoginSession, "state_data"> | null | undefined,
): ImpersonationContext | undefined {
  const record = readLoginSessionData(loginSession?.state_data).impersonation;
  return record
    ? { impersonator: record.impersonator, user: { user_id: record.user_id } }
    : undefined;
}

/**
 * The impersonation to go on with when a login resumes in a later request,
 * e.g. after MFA. Only the user who started it can go on with it; for anybody
 * else the login is an ordinary one.
 */
export async function resumeImpersonation(
  ctx: Ctx,
  tenantId: string,
  loginSession: LoginSession,
  signedInUser: User,
): Promise<{ user: User; impersonatingUser: User } | undefined> {
  const { users } = ctx.env.data;
  const record = readLoginSessionData(loginSession.state_data).impersonation;
  if (!record) return undefined;

  const impersonatingUser = await users.get(
    tenantId,
    record.impersonator.user_id,
  );
  if (!impersonatingUser) return undefined;
  const [started, resumed] = await Promise.all([
    resolvePrimaryUser(users, tenantId, impersonatingUser),
    resolvePrimaryUser(users, tenantId, signedInUser),
  ]);
  if (started.user_id !== resumed.user_id) return undefined;

  const user = await users.get(tenantId, record.user_id);
  if (!user || !(await canImpersonate(ctx, tenantId, impersonatingUser))) {
    throw new JSONHTTPException(403, {
      error: "access_denied",
      error_description: "Impersonation is no longer allowed",
    });
  }
  return { user, impersonatingUser };
}

/** The user this client's tokens are for, while the session's user acts as them. */
export function sessionImpersonation(
  session: Pick<Session, "authentication">,
  clientId: string,
): SessionImpersonation | undefined {
  return session.authentication?.impersonations?.find(
    (it) => it.client_id === clientId,
  );
}

/** The latest impersonation from a session, for a client or else for any. */
export async function sessionImpersonationContext(
  ctx: Ctx,
  tenantId: string,
  session: Pick<Session, "authentication" | "user_id">,
  clientId?: string,
): Promise<ImpersonationContext | undefined> {
  const mark =
    (clientId ? sessionImpersonation(session, clientId) : undefined) ??
    session.authentication?.impersonations?.at(-1);
  if (!mark) return undefined;
  const { users } = ctx.env.data;
  const [impersonator, user] = await Promise.all([
    users.get(tenantId, session.user_id),
    users.get(tenantId, mark.user_id),
  ]);
  return {
    impersonator: { user_id: session.user_id, email: impersonator?.email },
    user: { user_id: mark.user_id, email: user?.email },
  };
}

/** Note on the browser session that `clientId` got tokens for `userId`. */
export async function startSessionImpersonation(
  ctx: Ctx,
  tenantId: string,
  sessionId: string,
  clientId: string,
  userId: string,
): Promise<void> {
  const { sessions } = ctx.env.data;
  const session = await sessions.get(tenantId, sessionId);
  const updated =
    session &&
    (await sessions.update(tenantId, sessionId, {
      authentication: {
        methods: session.authentication?.methods ?? [],
        impersonations: [
          ...(session.authentication?.impersonations ?? []).filter(
            (it) => it.client_id !== clientId,
          ),
          {
            client_id: clientId,
            user_id: userId,
            started_at: new Date().toISOString(),
          },
        ],
      },
    }));
  // Without the note the client could silently get the session's own user, so
  // the login must not complete.
  if (!updated) {
    throw new JSONHTTPException(500, {
      message: "Failed to record the impersonation on the session",
    });
  }
}

/** The client got tokens for the session's own user again. */
export async function endSessionImpersonation(
  ctx: Ctx,
  tenantId: string,
  sessionId: string,
  clientId: string,
): Promise<void> {
  const { sessions } = ctx.env.data;
  const session = await sessions.get(tenantId, sessionId);
  if (!session?.authentication || !sessionImpersonation(session, clientId)) {
    return;
  }
  await sessions.update(tenantId, sessionId, {
    authentication: {
      ...session.authentication,
      // Kept when empty: see isReassignedSession.
      impersonations: session.authentication.impersonations?.filter(
        (it) => it.client_id !== clientId,
      ),
    },
  });
}

/**
 * Whether the session was handed from the user who signed in to another one.
 * Earlier versions did that when a user impersonated somebody, and emptied
 * the list of authentication methods; nothing else writes an empty list
 * without `impersonations`. Nobody signed in as the session's user, so it is
 * treated as absent and the user signs in again.
 */
export function isReassignedSession(
  session: Pick<Session, "authentication">,
): boolean {
  const { authentication } = session;
  return (
    !!authentication &&
    authentication.methods?.length === 0 &&
    authentication.impersonations === undefined
  );
}
