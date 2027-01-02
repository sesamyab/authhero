import { Context } from "hono";
import { z } from "@hono/zod-openapi";
import { JSONHTTPException } from "../errors/json-http-exception";
import { createFrontChannelAuthResponse, createRefreshToken } from "./common";
import { Bindings, Variables } from "../types";
import { computeCodeChallenge } from "../utils/crypto";
import { safeCompare } from "../utils/safe-compare";
import {
  AuthorizationResponseMode,
  TokenResponse,
  LogTypes,
  LoginSession,
  User,
} from "@authhero/adapter-interfaces";
import { GrantFlowUserResult } from "src/types/GrantFlowResult";
import { logMessage, LogParams } from "../helpers/logging";
import { getEnrichedClient, EnrichedClient } from "../helpers/client";
import { resolveSignInConnections } from "../helpers/database-connection-scope";
import { ssrfFetchOptionsFromEnv } from "../utils/ssrf-fetch";
import {
  isBlockedLinkedUser,
  listLinkedUsers,
  resolvePrimaryUser,
} from "../helpers/users";
import {
  impersonationContext,
  loginSessionImpersonation,
} from "../helpers/impersonation";
import { resolveTransferredRefreshTokenPolicy } from "../helpers/session-transfer";
import {
  resolveRequestedOrganization,
  RequestedOrganization,
} from "../helpers/requested-organization";

// OAuth 2.1 / RFC 7636: client_secret and code_verifier are independent and may co-exist.
// Proof-of-possession (one of client_secret, code_verifier, or RFC 7523 client_assertion)
// is enforced at runtime in `authorizationCodeGrantUser` so assertion-only flows can pass
// schema validation before the handler reads `client_authenticated_via_assertion`.
export const authorizationCodeGrantParamsSchema = z.object({
  grant_type: z.literal("authorization_code"),
  client_id: z.string(),
  code: z.string(),
  redirect_uri: z.string().optional(),
  client_secret: z.string().optional(),
  code_verifier: z.string().optional(),
  organization: z.string().optional(),
});

export type AuthorizationCodeGrantTypeParams = z.infer<
  typeof authorizationCodeGrantParamsSchema
>;

/**
 * Build a `feacft` log payload enriched with whatever context the failure path
 * has resolved so far. Auth0 surfaces these fields (username, connection,
 * scope, audience) on the failed-exchange log; populating them lets operators
 * triage without re-running the request. Secrets in `params` are redacted by
 * the logging helper before they reach storage.
 */
async function buildFailedExchangeLogParams(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  tenantId: string,
  params: AuthorizationCodeGrantTypeParams,
  code?: { user_id?: string } | null,
  loginSession?: LoginSession | null,
): Promise<Omit<LogParams, "type">> {
  const enrichment: Omit<LogParams, "type"> = { body: params };

  if (code?.user_id) {
    enrichment.userId = code.user_id;
    const user = await ctx.env.data.users
      .get(tenantId, code.user_id)
      .catch(() => undefined);
    if (user) {
      enrichment.username =
        user.email || user.phone_number || user.name || undefined;
      enrichment.connection = user.connection || undefined;
    }
  }

  if (loginSession) {
    enrichment.scope = loginSession.authParams.scope;
    enrichment.audience = loginSession.authParams.audience;
    const impersonation = loginSessionImpersonation(loginSession);
    if (impersonation) {
      // The login session's connection is how the impersonator signed in, and
      // nobody signed in as this user.
      enrichment.impersonation = impersonation;
      enrichment.connection = undefined;
    } else if (loginSession.auth_connection) {
      enrichment.connection = loginSession.auth_connection;
    }
    if (!enrichment.username && loginSession.authParams.username) {
      enrichment.username = loginSession.authParams.username;
    }
  }

  return enrichment;
}

// This is a new version that just returns the user
export async function authorizationCodeGrantUser(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  params: AuthorizationCodeGrantTypeParams,
  // The token endpoint resolves the client before dispatching (to enforce
  // `grant_types` first); pass it through so it is not looked up twice.
  preloadedClient?: EnrichedClient,
): Promise<GrantFlowUserResult> {
  const client =
    preloadedClient ??
    (await getEnrichedClient(
      ctx.env,
      params.client_id,
      ctx.var.tenant_id,
      ssrfFetchOptionsFromEnv(ctx.env),
    ));

  const code = await ctx.env.data.codes.get(
    client.tenant.id,
    params.code,
    "authorization_code",
  );

  // `login_id` is optional on the Code type (client-assertion jti markers
  // carry none); an authorization_code without one is not redeemable.
  if (!code || !code.user_id || !code.login_id) {
    logMessage(ctx, client.tenant.id, {
      ...(await buildFailedExchangeLogParams(ctx, client.tenant.id, params)),
      type: LogTypes.FAILED_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
      description: "Invalid client credentials",
    });
    throw new JSONHTTPException(403, { message: "Invalid client credentials" });
  } else if (new Date(code.expires_at) < new Date()) {
    const expiredLoginSession = await ctx.env.data.loginSessions
      .get(client.tenant.id, code.login_id)
      .catch(() => undefined);
    logMessage(ctx, client.tenant.id, {
      ...(await buildFailedExchangeLogParams(
        ctx,
        client.tenant.id,
        params,
        code,
        expiredLoginSession,
      )),
      type: LogTypes.FAILED_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
      description: "Code expired",
    });
    throw new JSONHTTPException(403, { message: "Code expired" });
  } else if (code.used_at) {
    // RFC 6749 §4.1.2: "If an authorization code is used more than once, the
    // authorization server MUST deny the request and SHOULD revoke (when
    // possible) all tokens previously issued based on that authorization
    // code." Revoke the original session + refresh tokens so the bearer
    // tokens issued from the first exchange stop working at userinfo etc.
    const revokedAt = new Date().toISOString();
    await ctx.env.data.refreshTokens
      .revokeByLoginSession(client.tenant.id, code.login_id, revokedAt)
      .catch((err) => {
        console.error(
          `Failed to revoke refresh tokens for login_id=${code.login_id}:`,
          err,
        );
      });
    const reusedLoginSession = await ctx.env.data.loginSessions
      .get(client.tenant.id, code.login_id)
      .catch(() => undefined);
    if (reusedLoginSession?.session_id) {
      await ctx.env.data.sessions
        .update(client.tenant.id, reusedLoginSession.session_id, {
          revoked_at: revokedAt,
        })
        .catch((err) => {
          console.error(
            `Failed to revoke session ${reusedLoginSession.session_id}:`,
            err,
          );
        });
    }

    logMessage(ctx, client.tenant.id, {
      ...(await buildFailedExchangeLogParams(
        ctx,
        client.tenant.id,
        params,
        code,
        reusedLoginSession,
      )),
      type: LogTypes.FAILED_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
      description: "Invalid authorization code",
    });
    // Auth0 returns 403 for invalid_grant; RFC 6749 §5.2 mandates 400. Gate
    // on the client's auth0_conformant flag (default true) — mirrors the
    // pattern in refresh-token.ts so both grants agree.
    const invalidGrantStatus = client.auth0_conformant === false ? 400 : 403;
    throw new JSONHTTPException(invalidGrantStatus, {
      error: "invalid_grant",
      error_description: "Invalid authorization code",
    });
  }

  const loginSession = await ctx.env.data.loginSessions.get(
    client.tenant.id,
    code.login_id,
  );

  if (!loginSession) {
    throw new JSONHTTPException(403, { message: "Invalid login" });
  }

  // RFC 6749 §10.5 / OIDC Core §3.1.3.2: the code MUST be redeemed by the
  // same client it was issued to. Without this check a code minted for
  // ClientA can be exchanged using ClientB's credentials, swapping the
  // azp/aud on the resulting token while keeping the original user, scope
  // and audience — a textbook code-injection vector when any code leaks.
  if (
    !loginSession.authParams.client_id ||
    loginSession.authParams.client_id !== client.client_id
  ) {
    // Auth0 returns 403 for invalid_grant; RFC 6749 §5.2 mandates 400. Gate
    // on the client's auth0_conformant flag (default true) — mirrors the
    // pattern in refresh-token.ts so both grants agree.
    const invalidGrantStatus = client.auth0_conformant === false ? 400 : 403;
    logMessage(ctx, client.tenant.id, {
      ...(await buildFailedExchangeLogParams(
        ctx,
        client.tenant.id,
        params,
        code,
        loginSession,
      )),
      type: LogTypes.FAILED_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
      description: "Authorization code was not issued to this client",
    });
    throw new JSONHTTPException(invalidGrantStatus, {
      error: "invalid_grant",
      error_description: "Authorization code was not issued to this client",
    });
  }

  // Validate organization parameter matches login session organization
  // Allow organization to be specified in token request even if login session has no org (Auth0 compatibility)
  if (params.organization && loginSession.authParams.organization) {
    if (params.organization !== loginSession.authParams.organization) {
      throw new JSONHTTPException(400, {
        error: "invalid_request",
        error_description:
          "Organization parameter does not match login session organization",
      });
    }
  }

  const authenticatedViaAssertion =
    ctx.var.client_authenticated_via_assertion === true;

  // Reject exchanges with no verifiable proof of possession: a confidential client
  // must supply client_secret (or RFC 7523 client_assertion); a public client must
  // supply code_verifier AND the stored code must carry a code_challenge issued at
  // /authorize. A bare code_verifier against a non-PKCE code is not proof and must
  // not authenticate.
  if (
    !authenticatedViaAssertion &&
    !params.client_secret &&
    !(params.code_verifier && code.code_challenge)
  ) {
    logMessage(ctx, client.tenant.id, {
      ...(await buildFailedExchangeLogParams(
        ctx,
        client.tenant.id,
        params,
        code,
        loginSession,
      )),
      type: LogTypes.FAILED_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
      description: "Missing client_secret and code_verifier",
    });
    throw new JSONHTTPException(401, {
      message: "client_secret or code_verifier is required",
    });
  }

  // OAuth 2.1 / RFC 7636: validate client_secret and PKCE independently — both may be present.
  if (!authenticatedViaAssertion && params.client_secret !== undefined) {
    if (!safeCompare(client.client_secret, params.client_secret)) {
      logMessage(ctx, client.tenant.id, {
        ...(await buildFailedExchangeLogParams(
          ctx,
          client.tenant.id,
          params,
          code,
          loginSession,
        )),
        type: LogTypes.FAILED_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
        description: "Invalid client credentials",
      });
      throw new JSONHTTPException(403, {
        message: "Invalid client credentials",
      });
    }
  }

  if (code.code_challenge) {
    // RFC 7636 §4.5: if code_challenge was sent at /authorize, code_verifier is required.
    if (!params.code_verifier) {
      logMessage(ctx, client.tenant.id, {
        ...(await buildFailedExchangeLogParams(
          ctx,
          client.tenant.id,
          params,
          code,
          loginSession,
        )),
        type: LogTypes.FAILED_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
        description: "Missing code_verifier",
      });
      throw new JSONHTTPException(403, {
        message: "Invalid client credentials",
      });
    }
    const method = code.code_challenge_method || "plain";
    const challenge = await computeCodeChallenge(params.code_verifier, method);
    if (!safeCompare(challenge, code.code_challenge)) {
      logMessage(ctx, client.tenant.id, {
        ...(await buildFailedExchangeLogParams(
          ctx,
          client.tenant.id,
          params,
          code,
          loginSession,
        )),
        type: LogTypes.FAILED_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
        description: "Invalid client credentials",
      });
      throw new JSONHTTPException(403, {
        message: "Invalid client credentials",
      });
    }
  }

  // Validate the redirect_uri (RFC 6749 requires exact string comparison)
  if (code.redirect_uri && code.redirect_uri !== params.redirect_uri) {
    logMessage(ctx, client.tenant.id, {
      ...(await buildFailedExchangeLogParams(
        ctx,
        client.tenant.id,
        params,
        code,
        loginSession,
      )),
      type: LogTypes.FAILED_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
      description: "Invalid redirect uri",
    });
    throw new JSONHTTPException(403, { message: "Invalid redirect uri" });
  }

  const codeUser = await ctx.env.data.users.get(client.tenant.id, code.user_id);
  if (!codeUser) {
    throw new JSONHTTPException(403, { message: "User not found" });
  }

  // Resolve to the cluster *root*, not one hop: a token whose `sub` names a
  // mid-chain identity reads downstream as a different person (issue #1250).
  const user = await resolvePrimaryUser(
    ctx.env.data.users,
    client.tenant.id,
    codeUser,
  );
  // Still linked after resolving means the chain never reached a root —
  // dangling, cyclic, or deeper than the cap. Refuse rather than mint a token
  // for a non-canonical identity.
  if (user.linked_to) {
    throw new JSONHTTPException(403, { message: "User not found" });
  }

  // Loaded once: the check below, the refresh-token policy for transferred
  // sessions and auth_time all read it.
  const session = loginSession.session_id
    ? await ctx.env.data.sessions.get(client.tenant.id, loginSession.session_id)
    : null;

  // The code of a sign-in through a linked account names the primary user.
  // Blocking the linked account ends the session of that sign-in, and the code
  // ends with it. The login session has the connection that was used, so other
  // sign-ins don't get this answer. The code of any session that has ended is
  // refused further down.
  const { auth_connection } = loginSession;
  const sessionEnded =
    !!loginSession.session_id && (!session || !!session.revoked_at);
  let endedByBlock = false;
  if (sessionEnded) {
    const linkedUsers = await listLinkedUsers(
      ctx.env.data.users,
      client.tenant.id,
      user.user_id,
    );
    for (const linked of linkedUsers.filter(isBlockedLinkedUser)) {
      const isSignInConnection = await resolveSignInConnections(
        ctx.env.data.connections,
        client.tenant.id,
        linked,
      );
      if (!auth_connection || isSignInConnection(auth_connection)) {
        endedByBlock = true;
        break;
      }
    }
  }

  if (isBlockedLinkedUser(codeUser) || endedByBlock) {
    throw new JSONHTTPException(403, {
      error: "access_denied",
      error_description: "User is blocked",
    });
  }

  // The login session records who acts as this user. Its own user is the one
  // who signed in, so without the record the tokens would claim the target did.
  const recorded = loginSessionImpersonation(loginSession);

  // The record can change after the code was issued, e.g. when the impersonate
  // page is submitted twice. So the code has to be for the user it names, or
  // without one for the user who signed in. Hooks may have linked that user,
  // and login sessions of silent authentication don't name one.
  const expectedUserId = recorded?.user.user_id ?? loginSession.user_id;
  if (
    expectedUserId &&
    expectedUserId !== user.user_id &&
    expectedUserId !== codeUser.user_id
  ) {
    const expectedUser = await ctx.env.data.users.get(
      client.tenant.id,
      expectedUserId,
    );
    const expectedPrimary =
      expectedUser &&
      (await resolvePrimaryUser(
        ctx.env.data.users,
        client.tenant.id,
        expectedUser,
      ));
    if (expectedPrimary?.user_id !== user.user_id) {
      logMessage(ctx, client.tenant.id, {
        ...(await buildFailedExchangeLogParams(
          ctx,
          client.tenant.id,
          params,
          code,
          loginSession,
        )),
        type: LogTypes.FAILED_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
        description: "Authorization code does not match the login's user",
      });
      throw new JSONHTTPException(
        client.auth0_conformant === false ? 400 : 403,
        {
          error: "invalid_grant",
          error_description: "Invalid authorization code",
        },
      );
    }
  }

  let impersonatingUser: User | undefined;
  if (recorded) {
    impersonatingUser =
      (await ctx.env.data.users.get(
        client.tenant.id,
        recorded.impersonator.user_id,
      )) ?? undefined;
    if (!impersonatingUser || impersonatingUser.blocked) {
      logMessage(ctx, client.tenant.id, {
        ...(await buildFailedExchangeLogParams(
          ctx,
          client.tenant.id,
          params,
          code,
          loginSession,
        )),
        type: LogTypes.FAILED_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
        description: "The impersonating user is blocked or no longer exists",
      });
      throw new JSONHTTPException(
        client.auth0_conformant === false ? 400 : 403,
        {
          error: "invalid_grant",
          error_description: "Invalid authorization code",
        },
      );
    }
    ctx.set("impersonation", impersonationContext(impersonatingUser, user));
  }

  // Resolve the login session's organization (an id or a name) before the
  // code is spent. One that no longer exists — deleted or renamed since the
  // login, or written directly through an adapter — is refused like the
  // refresh-token and token-exchange grants do: its raw value must never be
  // signed into `org_id`, which a user allowed into every organization would
  // otherwise get past the membership check (#1907).
  let organization: RequestedOrganization | undefined;
  try {
    organization = await resolveRequestedOrganization(
      ctx.env.data,
      client.tenant.id,
      loginSession.authParams.organization,
    );
  } catch (err) {
    if (!(err instanceof JSONHTTPException)) {
      throw err;
    }
    logMessage(ctx, client.tenant.id, {
      ...(await buildFailedExchangeLogParams(
        ctx,
        client.tenant.id,
        params,
        code,
        loginSession,
      )),
      type: LogTypes.FAILED_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
      description: `Organization '${loginSession.authParams.organization}' not found`,
    });
    throw err;
  }

  await ctx.env.data.codes.used(client.tenant.id, params.code);

  // The sign-in was ended after the code was issued: its session was revoked
  // or deleted. A session is always stored before the login session names it.
  if (sessionEnded) {
    logMessage(ctx, client.tenant.id, {
      ...(await buildFailedExchangeLogParams(
        ctx,
        client.tenant.id,
        params,
        code,
        loginSession,
      )),
      type: LogTypes.FAILED_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
      description: session
        ? "Session has been revoked"
        : "Session no longer exists",
    });
    throw new JSONHTTPException(client.auth0_conformant === false ? 400 : 403, {
      error: "invalid_grant",
      error_description: "Invalid authorization code",
    });
  }

  // A session created from a session_transfer_token only yields a refresh
  // token when this client allows it. The login itself still succeeds.
  const refreshTokenPolicy = resolveTransferredRefreshTokenPolicy(
    client,
    session,
  );

  let refreshTokenWire: string | undefined;
  if (
    loginSession.session_id &&
    refreshTokenPolicy.allowed &&
    !impersonatingUser &&
    loginSession.authParams.scope?.split(" ").includes("offline_access")
  ) {
    // If the offline_access scope is requested, we need to create a refresh token
    const created = await createRefreshToken(ctx, {
      session_transfer: refreshTokenPolicy.session_transfer,
      max_expires_at: refreshTokenPolicy.max_expires_at,
      user,
      client,
      login_id: loginSession.id,
      // Guarded on above, so this is always set here.
      session_id: loginSession.session_id,
      organization: loginSession.authParams.organization,
      auth_connection: loginSession.auth_connection,
      auth_strategy: loginSession.auth_strategy,
      scope: loginSession.authParams.scope,
      audience: loginSession.authParams.audience,
    });
    refreshTokenWire = created.wireToken;
  }

  // OIDC Core §2: auth_time is REQUIRED when max_age is used and OPTIONAL
  // otherwise. We always compute it when a session is available so RPs can
  // detect re-authentication (e.g. prompt=login flows). The conformance
  // suite's oidcc-prompt-login test compares auth_time between two
  // authorizations and silently fails ("auth_time cannot be checked") when
  // either id_token omits it.
  let auth_time: number | undefined;
  if (session?.authenticated_at) {
    auth_time = Math.floor(new Date(session.authenticated_at).getTime() / 1000);
  }

  return {
    user,
    impersonatingUser,
    client,
    loginSession,
    session_id: loginSession.session_id,
    refresh_token: refreshTokenWire,
    organization,
    auth_time,
    authParams: {
      ...loginSession.authParams,
      // Use the state and nonce from the code as it might differ if it's a silent auth login
      state: code.state,
      nonce: code.nonce,
      // Ensure WEB_MESSAGE is explicitly passed, as createAuthResponse relies on it
      response_mode: AuthorizationResponseMode.WEB_MESSAGE,
      // Pass through other relevant authParams from the loginSession or original request if necessary
      // For authorization_code grant, these are usually fixed or derived, not directly from params
      client_id: client.client_id, // ensure client_id is from the validated client
      scope: loginSession.authParams.scope, // scope from original authorization request
      audience: loginSession.authParams.audience, // audience from original authorization request
    },
  };
}

// TODO: This should be removed and handeled in the authorize endpoint
export async function authorizationCodeGrant(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  params: AuthorizationCodeGrantTypeParams,
): Promise<TokenResponse | Response> {
  const result = await authorizationCodeGrantUser(ctx, params);

  // createAuthResponse will handle returning TokenResponse directly for WEB_MESSAGE
  // or a full Response for other cases (though not expected here due to fixed response_mode)
  return createFrontChannelAuthResponse(ctx, result);
}
