import { Context } from "hono";
import { UNIVERSAL_AUTH_SESSION_EXPIRES_IN_SECONDS } from "../constants";
import {
  AuthParams,
  Session,
  Strategy,
  promptSettingSchema,
  isDatabaseConnectionStrategy,
} from "@authhero/adapter-interfaces";
import { EnrichedClient } from "../helpers/client";
import { Bindings, Variables } from "../types";
import { createFrontChannelAuthResponse } from "./common";
import { sendLink } from "../emails";
import generateOTP from "../utils/otp";
import { nanoid } from "nanoid";
import { stringifyAuth0Client } from "../utils/client-info";
import type { SessionCookieDiagnostics } from "../utils/cookies";
import { createLoginSessionWithData } from "../state-machines/login-session-data";
import { stripSessionTransferToken } from "../utils/session-transfer-token";
import {
  codeRecipientState,
  findCodeRecipient,
  hidesRejectedRecipient,
} from "../helpers/code-recipient";
import { RecipientRejectedError } from "../errors/recipient-rejected-error";
import { LOGIN_BASE_PATH } from "../login-path";
import { isBlockedLinkedUser } from "../helpers/users";

interface UniversalAuthParams {
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>;
  client: EnrichedClient;
  session?: Session;
  authParams: AuthParams;
  auth0Client?: string;
  connection?: string;
  login_hint?: string;
  screen_hint?: string;
  /** What the browser sent on this /authorize; ends up on the login log. */
  sessionCookie?: SessionCookieDiagnostics;
}

/**
 * Recover the connection/strategy the existing session was originally
 * established with. On SSO re-use we complete the login without re-running a
 * credential flow, so nothing supplies `authStrategy` — and without it the
 * SUCCESS_LOGIN log (and post-login hook event) fall back to the *primary*
 * identity's `user.connection`, which is wrong for users who authenticated via
 * a linked secondary identity (e.g. email or an OIDC connection). The real
 * connection used is persisted on the originating login session as
 * `auth_strategy` / `auth_connection`, so read it back from there.
 */
async function recoverSessionAuthStrategy(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  tenantId: string,
  session: Session,
): Promise<{
  authStrategy?: { strategy: string; strategy_type: string };
  authConnection?: string;
}> {
  if (!session.login_session_id) {
    return {};
  }
  const originLoginSession = await ctx.env.data.loginSessions
    .get(tenantId, session.login_session_id)
    .catch(() => undefined);
  return {
    authStrategy: originLoginSession?.auth_strategy,
    authConnection: originLoginSession?.auth_connection,
  };
}

// Helper function to check if session has exceeded max_age
function isSessionExpiredByMaxAge(
  session: Session | undefined,
  maxAge: number | undefined,
): boolean {
  if (!session || maxAge === undefined) {
    return false;
  }

  // Check if session's authenticated_at is older than max_age seconds
  const authenticatedAt = new Date(session.authenticated_at).getTime();
  const maxAgeMs = maxAge * 1000;
  const now = Date.now();

  return now - authenticatedAt > maxAgeMs;
}

export async function universalAuth({
  ctx,
  session,
  client,
  authParams,
  connection,
  login_hint,
  screen_hint,
  sessionCookie,
}: UniversalAuthParams) {
  const url = new URL(ctx.req.url);
  if (ctx.var.custom_domain) {
    url.hostname = ctx.var.custom_domain;
  }
  // The URL is stored on the login session and shown to hooks, logs and log
  // streams. A session_transfer_token is a credential and must not follow it,
  // as a parameter or inside a Request Object.
  const authorizationUrl = stripSessionTransferToken(url.toString());

  const { ip, auth0_client, useragent } = ctx.var;

  // Convert structured auth0_client back to string for storage
  const auth0Client = stringifyAuth0Client(auth0_client);

  // OIDC Core 3.1.2.1: If max_age is present and session is older than max_age,
  // we must re-authenticate the user (treat as if there's no session)
  if (isSessionExpiredByMaxAge(session, authParams.max_age)) {
    session = undefined;
  }

  // OIDC Core 3.1.2.1: prompt=login forces re-authentication, even when a
  // session exists. The prompt parameter is space-delimited and may contain
  // multiple values (e.g. "login consent"). We treat `select_account` the same
  // as `login` — authhero is single-session per browser, so the only way to
  // honor "pick another account" is to force re-authentication.
  const promptValues = authParams.prompt?.split(" ") ?? [];
  if (
    promptValues.includes("login") ||
    promptValues.includes("select_account")
  ) {
    session = undefined;
  }

  const loginSession = await createLoginSessionWithData(
    ctx.env.data.loginSessions,
    client.tenant.id,
    {
      expires_at: new Date(
        Date.now() + UNIVERSAL_AUTH_SESSION_EXPIRES_IN_SECONDS * 1000,
      ).toISOString(),
      authParams,
      csrf_token: nanoid(),
      authorization_url: authorizationUrl,
      ip,
      useragent,
      auth0Client,
    },
    sessionCookie ? { session_cookie: sessionCookie } : {},
  );
  // Lets logMessage tag this request's log entries with the login session.
  ctx.set("loginSession", loginSession);

  // Check if the user in the login_hint matches the user in the session
  if (session && login_hint && screen_hint !== "login") {
    const user = await ctx.env.data.users.get(
      client.tenant.id,
      session.user_id,
    );

    if (user?.email === login_hint && !isBlockedLinkedUser(user)) {
      // Let createFrontChannelAuthResponse handle the session linking and state transitions
      // It will authenticate the login session with the existing session
      const { authStrategy, authConnection } = await recoverSessionAuthStrategy(
        ctx,
        client.tenant.id,
        session,
      );
      return createFrontChannelAuthResponse(ctx, {
        client,
        loginSession,
        authParams,
        user,
        existingSessionIdToLink: session.id,
        authStrategy,
        authConnection,
      });
    }
  }

  // If the caller specifies the email connection plus a login_hint, send the
  // user straight to the email OTP challenge with a fresh code.
  if (connection === Strategy.EMAIL && login_hint) {
    const recipient = await findCodeRecipient(
      ctx,
      client.tenant.id,
      login_hint,
    );
    // Without a recipient nothing is sent, and the page is the usual one.
    if (recipient) {
      const otp = generateOTP();
      await ctx.env.data.codes.create(client.tenant.id, {
        code_id: otp,
        code_type: "otp",
        login_id: loginSession.id,
        expires_at: new Date(
          Date.now() + UNIVERSAL_AUTH_SESSION_EXPIRES_IN_SECONDS * 1000,
        ).toISOString(),
        redirect_uri: authParams.redirect_uri,
        state: codeRecipientState(recipient.to, ctx.get("countryCode"), {
          account: recipient.account,
        }),
      });
      try {
        await sendLink(ctx, {
          code: otp,
          to: recipient.to,
          authParams,
        });
      } catch (err) {
        if (
          !(err instanceof RecipientRejectedError) ||
          !hidesRejectedRecipient(client, login_hint)
        ) {
          throw err;
        }
        // As when nothing was sent, so a resend also answers as usual.
        await ctx.env.data.codes.remove(client.tenant.id, otp);
      }
    }

    return ctx.redirect(
      `${LOGIN_BASE_PATH}/login/email-otp-challenge?state=${loginSession.id}`,
    );
  }

  // If there is a session, silently continue the auth flow with the existing
  // user (Auth0-compatible SSO behavior). Callers wanting to switch accounts
  // must pass `prompt=login`, `prompt=select_account`, or `screen_hint=login`.
  if (session && screen_hint !== "login") {
    const user = await ctx.env.data.users.get(
      client.tenant.id,
      session.user_id,
    );

    if (user && !isBlockedLinkedUser(user)) {
      const { authStrategy, authConnection } = await recoverSessionAuthStrategy(
        ctx,
        client.tenant.id,
        session,
      );
      return createFrontChannelAuthResponse(ctx, {
        client,
        loginSession,
        authParams,
        user,
        existingSessionIdToLink: session.id,
        authStrategy,
        authConnection,
      });
    }
  }

  if (
    connection === Strategy.EMAIL &&
    client.connections.some((c) => c.strategy === Strategy.EMAIL)
  ) {
    return ctx.redirect(
      `${LOGIN_BASE_PATH}/login/login-passwordless-identifier?state=${loginSession.id}`,
    );
  }

  const promptSettings = await ctx.env.data.promptSettings.get(
    client.tenant.id,
  );
  // Parse with schema to apply defaults (identifier_first defaults to true)
  const settings = promptSettingSchema.parse(promptSettings || {});

  // Check if password connection is available
  const hasPasswordConnection = client.connections.some((c) =>
    isDatabaseConnectionStrategy(c.strategy),
  );

  // If identifier_first is explicitly false and password auth is available,
  // use the combined login screen
  if (settings.identifier_first === false && hasPasswordConnection) {
    return ctx.redirect(`${LOGIN_BASE_PATH}/login?state=${loginSession.id}`);
  }

  return ctx.redirect(
    `${LOGIN_BASE_PATH}/login/identifier?state=${loginSession.id}`,
  );
}
