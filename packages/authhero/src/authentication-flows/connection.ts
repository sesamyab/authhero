import { Context } from "hono";
import {
  AuthParams,
  Connection,
  LoginSession,
  LogTypes,
  Strategy,
  StrategyType,
  trimCredentialFields,
} from "@authhero/adapter-interfaces";
import { EnrichedClient } from "../helpers/client";
import { JSONHTTPException } from "../errors/json-http-exception";
import { logMessage } from "../helpers/logging";
import { stringifyAuth0Client } from "../utils/client-info";
import { Bindings, Variables } from "../types";
import {
  OAUTH2_CODE_EXPIRES_IN_SECONDS,
  UNIVERSAL_AUTH_SESSION_EXPIRES_IN_SECONDS,
  isTryConnectionClientId,
} from "../constants";
import {
  getStrategy,
  resolveConnectionCallbackUrl,
  useStoredConnectionCallbackUrl,
  getProviderFromConnection,
  isEmailUnverifiedWithoutFlag,
  ENTERPRISE_STRATEGIES,
} from "../strategies";
import { getEnrichedClient } from "../helpers/client";
import { prefetchClientBundle } from "../helpers/prefetch-client-bundle";
import { isCimdClientId } from "../helpers/cimd";
import { getOrCreateUserByProvider } from "../helpers/users";
import { isCustomNonLoginStrategy } from "../strategies/custom-strategy";
import {
  buildFederatedSubject,
  matchesWithinConnection,
} from "../helpers/federated-user-id";
import { isEntraEmailTrusted } from "../helpers/entra-directory";
import {
  routeFederatedAccount,
  WorkspaceSignIn,
} from "../helpers/workspace-enforcement";
import { finalizeAuthenticatedSession } from "./common";
import { isDeviceLoginSession } from "../helpers/device-flow";
import { isConnectLoginSession } from "../helpers/dcr/connect-state";
import { setTenantId } from "../helpers/set-tenant-id";
import { resolveLoginSessionTenant } from "../helpers/login-session-tenant";
import { writeTryConnectionResult } from "./try-connection";
import { nanoid } from "nanoid";
import type { SessionCookieDiagnostics } from "../utils/cookies";
import { createLoginSessionWithData } from "../state-machines/login-session-data";
import { formPostResponse } from "../utils/form-post";

/**
 * The management API trims connection secrets on write, but a secret saved
 * before it did may still carry a pasted newline or space, which the
 * upstream token endpoint rejects as invalid_client. Trim before the
 * strategy exchanges the code.
 */
function withTrimmedSecrets(connection: Connection): Connection {
  if (!connection.options) return connection;
  return {
    ...connection,
    options: trimCredentialFields(connection.options, [
      "client_secret",
      "app_secret",
    ]),
  };
}

export async function connectionAuth(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  client: EnrichedClient,
  connectionName: string,
  authParams: AuthParams,
  // The login session keyed by authParams.state, when the caller already
  // looked it up. `null` means "looked up, not found" (we create one);
  // `undefined` means "not looked up" (we fetch it here).
  preloadedLoginSession?: LoginSession | null,
  // What the browser sent on /authorize; ends up on the login log.
  sessionCookie?: SessionCookieDiagnostics,
) {
  if (!authParams.state) {
    throw new JSONHTTPException(400, { message: "State not found" });
  }

  const connection = client.connections.find((p) => p.name === connectionName);

  // A custom connection without a login handler only holds users created
  // server-side, so for a login it doesn't exist.
  if (
    !connection ||
    isCustomNonLoginStrategy(connection.strategy, ctx.env.STRATEGIES)
  ) {
    ctx.set("client_id", client.client_id);
    await logMessage(ctx, client.tenant.id, {
      type: LogTypes.FAILED_LOGIN,
      description: "Connection not found",
    });

    throw new JSONHTTPException(403, { message: "Connection Not Found" });
  }

  let loginSession =
    preloadedLoginSession !== undefined
      ? preloadedLoginSession
      : await ctx.env.data.loginSessions.get(
          client.tenant.id,
          authParams.state,
        );

  if (!loginSession) {
    const ip = ctx.get("ip");
    const useragent = ctx.get("useragent");
    const auth0_client = ctx.get("auth0_client");

    loginSession = await createLoginSessionWithData(
      ctx.env.data.loginSessions,
      client.tenant.id,
      {
        expires_at: new Date(
          Date.now() + UNIVERSAL_AUTH_SESSION_EXPIRES_IN_SECONDS * 1000,
        ).toISOString(),
        authParams,
        csrf_token: nanoid(),
        ip,
        useragent,
        auth0Client: stringifyAuth0Client(auth0_client),
      },
      sessionCookie ? { session_cookie: sessionCookie } : {},
    );
  }

  const strategy = getStrategy(ctx, connection.strategy);

  // Without an authorization_url /authorize/resume can't send the browser
  // back to the host the login started on, so the callback stays there.
  const callbackUrl = await resolveConnectionCallbackUrl(
    ctx,
    connection,
    client.tenant.id,
    { stayOnRequestHost: !loginSession.authorization_url },
  );
  const result = await strategy.getRedirect(
    ctx,
    connection,
    authParams.username,
  );

  await ctx.env.data.codes.create(client.tenant.id, {
    login_id: loginSession.id,
    code_id: result.code,
    code_type: "oauth2_state",
    connection_id: connection.id,
    code_verifier: result.codeVerifier,
    // The callback redeems the upstream code with this exact redirect_uri.
    redirect_uri: callbackUrl,
    expires_at: new Date(
      Date.now() + OAUTH2_CODE_EXPIRES_IN_SECONDS * 1000,
    ).toISOString(),
  });

  // SAML HTTP-POST binding: the browser carries the request to the IdP in an
  // auto-submitting form.
  if (result.formPost) {
    return formPostResponse(result.redirectUrl, result.formPost, new Headers());
  }

  // Use direct Response instead of ctx.redirect() to avoid double encoding
  return new Response(null, {
    status: 302,
    headers: {
      location: result.redirectUrl,
    },
  });
}

interface SocialAuthCallbackParams {
  code: string;
  state: string;
}

export async function connectionCallback(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  { code, state }: SocialAuthCallbackParams,
) {
  const { env } = ctx;

  const auth0state = await env.data.codes.get(
    ctx.var.tenant_id || "",
    state,
    "oauth2_state",
  );
  if (!auth0state || !auth0state.connection_id || !auth0state.login_id) {
    throw new JSONHTTPException(403, { message: "State not found" });
  }
  useStoredConnectionCallbackUrl(ctx, auth0state.redirect_uri);

  const loginSession = await env.data.loginSessions.get(
    ctx.var.tenant_id || "",
    auth0state.login_id,
  );
  if (!loginSession) {
    throw new JSONHTTPException(403, { message: "Session not found" });
  }

  // Cross-domain handling is owned by /authorize/resume — we unconditionally
  // finalize the login session here and let the resume endpoint 302 the
  // browser back to the original authorization host if needed. This avoids
  // the fragile 307-POST re-dispatch the old code used.

  // A session of another tenant than the request resolved is treated as
  // missing (some adapters load the session by id alone). /callback is
  // state-keyed, so without a request tenant the login session row decides:
  // a CIMD client_id (https URL) has a stub row in every tenant that uses
  // it and can't identify the tenant (#1731).
  const sessionTenant = resolveLoginSessionTenant(
    ctx.var.tenant_id,
    loginSession,
  );
  if (!sessionTenant.ok) {
    throw new JSONHTTPException(403, { message: "Session not found" });
  }
  const sessionTenantId = sessionTenant.tenantId;

  // Warm the bundle before getEnrichedClient so its parallel config fetch
  // collapses to a single cache key.
  const sessionClientId = loginSession.authParams.client_id;
  if (sessionClientId && !isCimdClientId(sessionClientId)) {
    // Without a tenant the prefetch discovers it via clients.getByClientId.
    await prefetchClientBundle(ctx, {
      client_id: sessionClientId,
      tenant_id: sessionTenantId,
    }).catch(() => {});
  }

  const client = await getEnrichedClient(
    env,
    loginSession.authParams.client_id,
    sessionTenantId,
  );

  ctx.set("client_id", client.client_id);
  setTenantId(ctx, client.tenant.id);

  const isTryMode = isTryConnectionClientId(client.client_id);
  const connectionId: string = auth0state.connection_id;

  const storedConnection = client.connections.find(
    (p) => p.id === connectionId,
  );
  const connection = storedConnection && withTrimmedSecrets(storedConnection);

  if (!connection) {
    await logMessage(ctx, client.tenant.id, {
      type: LogTypes.FAILED_LOGIN,
      description: "Connection not found",
    });
    if (isTryMode) {
      return writeTryConnectionResult(ctx, client.tenant.id, loginSession, {
        status: "error",
        connection_id: connectionId,
        error: "connection_not_found",
        error_description: "Connection not found",
        completed_at: new Date().toISOString(),
      });
    }
    throw new JSONHTTPException(403, { message: "Connection not found" });
  }

  ctx.set("connection", connection.name);

  // A /connect/start login session carries no redirect_uri — it authenticates
  // the user for the DCR consent flow rather than issuing tokens. Skip the
  // redirect_uri requirement for it; finalizeAuthenticatedSession →
  // /authorize/resume → createFrontChannelAuthResponse hands control back to
  // the connect screen.
  if (
    !isConnectLoginSession(loginSession.state_data) &&
    !isDeviceLoginSession(loginSession.state_data) &&
    !loginSession.authParams.redirect_uri
  ) {
    await logMessage(ctx, client.tenant.id, {
      type: LogTypes.FAILED_LOGIN,
      description: "Redirect URI not defined",
    });
    throw new JSONHTTPException(403, { message: "Redirect URI not defined" });
  }

  const strategy = getStrategy(ctx, connection.strategy);

  // A replayed SAMLResponse would otherwise log in again for as long as the
  // assertion is valid. Consume before validating so concurrent replays race
  // on the same atomic update.
  if (
    strategy.singleUseState &&
    !(await env.data.codes.consume(client.tenant.id, state))
  ) {
    await logMessage(ctx, client.tenant.id, {
      type: LogTypes.FAILED_LOGIN,
      description: "Connection state already used",
    });
    throw new JSONHTTPException(403, { message: "State already used" });
  }

  if (isTryMode) {
    const completedAt = new Date().toISOString();
    try {
      const withRaw = strategy.validateAuthorizationCodeAndGetUserWithRaw
        ? await strategy.validateAuthorizationCodeAndGetUserWithRaw(
            ctx,
            connection,
            code,
            auth0state.code_verifier,
          )
        : {
            userinfo: await strategy.validateAuthorizationCodeAndGetUser(
              ctx,
              connection,
              code,
              auth0state.code_verifier,
            ),
            raw: null,
          };
      ctx.set("user_id", withRaw.userinfo.sub);
      return writeTryConnectionResult(ctx, client.tenant.id, loginSession, {
        status: "success",
        connection_id: connectionId,
        connection_name: connection.name,
        strategy: connection.strategy,
        userinfo: withRaw.userinfo as Record<string, unknown>,
        raw: withRaw.raw,
        completed_at: completedAt,
      });
    } catch (err) {
      const description =
        err instanceof Error ? err.message : "Strategy validation failed";
      await logMessage(ctx, client.tenant.id, {
        type: LogTypes.FAILED_LOGIN,
        description: `Try connection failed: ${description}`,
      });
      return writeTryConnectionResult(ctx, client.tenant.id, loginSession, {
        status: "error",
        connection_id: connectionId,
        connection_name: connection.name,
        strategy: connection.strategy,
        error: "strategy_error",
        error_description: description,
        completed_at: completedAt,
      });
    }
  }

  // Prefer the raw-capturing variant so the entire upstream claim set is
  // persisted to profileData (Auth0 parity — e.g. waad's upn /
  // preferred_username / unique_name / oid). Strategies that don't implement it
  // (most social ones) fall back to the normalized userinfo with raw: null, so
  // their behavior is unchanged.
  const { userinfo, raw } = strategy.validateAuthorizationCodeAndGetUserWithRaw
    ? await strategy.validateAuthorizationCodeAndGetUserWithRaw(
        ctx,
        connection,
        code,
        auth0state.code_verifier,
      )
    : {
        userinfo: await strategy.validateAuthorizationCodeAndGetUser(
          ctx,
          connection,
          code,
          auth0state.code_verifier,
        ),
        raw: null,
      };

  // Before anything is looked up or created for the account: one that has to
  // sign in through its Google Workspace connection gets no user and no
  // session here. `login_hint` only preselects it, that connection's own
  // callback is what checks who comes back.
  const workspaceConnection = await routeFederatedAccount(ctx, client, {
    connection,
    email: userinfo.email,
    claims: raw,
  });
  if (workspaceConnection) {
    return connectionAuth(
      ctx,
      client,
      workspaceConnection.name,
      {
        ...loginSession.authParams,
        state: loginSession.id,
        username: userinfo.email,
      },
      loginSession,
    );
  }

  const { sub, external_id, ...normalizedProfile } = userinfo;

  ctx.set("user_id", sub);

  // Persist the full decoded upstream claims when the strategy exposes them
  // (id_token / userinfo claims only — no tokens or secrets), with the
  // normalized fields taking precedence. `sub` is dropped since it maps to
  // user_id, matching the prior profileData shape.
  let profileData: Record<string, unknown> = { ...normalizedProfile };
  if (raw) {
    const rawClaims = { ...raw };
    delete rawClaims.sub;
    profileData = { ...rawClaims, ...normalizedProfile };
  }

  const email =
    userinfo.email?.toLocaleLowerCase() ||
    `${connection.name}.${sub}@${new URL(ctx.env.ISSUER).hostname}`;

  ctx.set("username", email);

  // These strategies match users within the connection by id
  // (`{strategy}|{connection}|{subject}`, or `waad|{subject}`): they require a
  // subject from the identity provider. An empty one would give every such
  // user the same id.
  if (matchesWithinConnection(connection.strategy)) {
    const subject =
      connection.strategy === Strategy.SAMLP &&
      sub.startsWith(`${connection.name}|`)
        ? sub.slice(connection.name.length + 1)
        : sub;
    if (!subject.trim()) {
      logMessage(ctx, client.tenant.id, {
        type: LogTypes.FAILED_LOGIN,
        description: `The identity provider of connection ${connection.name} sent no user id`,
        connection: connection.name,
        strategy: connection.strategy,
      });
      throw new JSONHTTPException(400, {
        error: "access_denied",
        error_description: "The identity provider did not send a user id",
      });
    }
  }

  const isEnterprise = ENTERPRISE_STRATEGIES.has(connection.strategy);
  const strategy_type = isEnterprise ? "enterprise" : StrategyType.SOCIAL;
  const isSocial = !isEnterprise;

  const isEntra = connection.strategy === Strategy.WAAD;
  // Microsoft Entra ID: the email is only used (to find an existing user of
  // the connection, and as verified) when the connection names one directory
  // and the token comes from it. Otherwise the login matches the subject only.
  const entraEmailTrusted = isEntra && isEntraEmailTrusted(connection, raw);

  const user = await getOrCreateUserByProvider(ctx, {
    client,
    username: email,
    provider: getProviderFromConnection(connection),
    connection: connection.name,
    // The samlp strategy already returns `{connection}|{user id}`.
    userId:
      connection.strategy === Strategy.SAMLP
        ? sub
        : buildFederatedSubject(connection, sub),
    externalIdentity:
      external_id && connection.id
        ? { connection_id: connection.id, external_id }
        : undefined,
    profileData,
    isSocial,
    ip: ctx.var.ip,
    set_user_root_attributes: connection.options.set_user_root_attributes,
    selfService: connection.self_service,
    emailUnverifiedWithoutFlag: isEmailUnverifiedWithoutFlag(
      connection.strategy,
      ctx.env.STRATEGIES,
    ),
    ...(isEntra
      ? {
          matchByIdentifier: entraEmailTrusted,
          emailUntrusted: !entraEmailTrusted,
        }
      : {}),
  });

  const workspaceSignIn: WorkspaceSignIn | undefined =
    connection.strategy === Strategy.GOOGLE_APPS && typeof raw?.hd === "string"
      ? { connection: connection.name, hosted_domain: raw.hd.toLowerCase() }
      : undefined;

  return finalizeAuthenticatedSession(ctx, {
    client,
    loginSession,
    user,
    workspaceSignIn,
    authConnection: connection.name,
    authStrategy: {
      strategy: connection.strategy,
      strategy_type,
    },
  });
}
