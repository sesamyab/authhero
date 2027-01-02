import { Context } from "hono";
import {
  AuthorizationResponseType,
  AuthorizationResponseMode,
  CodeChallengeMethod,
  LogTypes,
  LoginSession,
  Session,
} from "@authhero/adapter-interfaces";
import { EnrichedClient } from "../helpers/client";
import { logMessage } from "../helpers/logging";
import { Bindings, Variables } from "../types";
import { serializeAuthCookie, clearAuthCookie } from "../utils/cookies";
import renderAuthIframe from "../utils/authIframe";
import { formPostResponse } from "../utils/form-post";
import { createAuthTokens, createCodeData } from "./common";
import { resolveConnectionName } from "../helpers/connection";

import { nanoid } from "nanoid";
import {
  calculateScopesAndPermissions,
  TokenAuthorizationClaims,
  userCanAccessOrganization,
} from "../helpers/scopes-permissions";
import { getMissingConsentScopes } from "../helpers/consent";
import { isBlockedLinkedUser, resolvePrimaryUser } from "../helpers/users";
import { sessionSatisfiesMfa } from "../helpers/session-mfa";
import {
  sessionImpersonation,
  sessionImpersonationContext,
} from "../helpers/impersonation";
import { postLoginActionsForSilentAuth } from "../hooks/index";
import {
  checkWorkspacePolicy,
  WORKSPACE_SIGN_IN_REQUIRED,
} from "../helpers/workspace-enforcement";

// OAuth 2.0 Multiple Response Type Encoding Practices §3: the default
// response_mode is `query` only for `response_type=code`; every other
// response_type (Implicit `token` / `id_token` / `id_token token`, Hybrid
// `code id_token` / `code token` / `code id_token token`) defaults to
// `fragment`. The OIDF check `RejectErrorInUrlQuery` enforces this for error
// responses too, so we use the same predicate for success and failure paths.
// An explicit response_mode (query/fragment) on the request always wins.
function shouldUseFragment(
  response_type: AuthorizationResponseType,
  response_mode?: AuthorizationResponseMode,
): boolean {
  if (response_mode === AuthorizationResponseMode.QUERY) return false;
  if (response_mode === AuthorizationResponseMode.FRAGMENT) return true;
  return response_type !== AuthorizationResponseType.CODE;
}

interface SilentAuthParams {
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>;
  client: EnrichedClient;
  session?: Session;
  redirect_uri: string;
  state: string;
  response_type: AuthorizationResponseType;
  response_mode?: AuthorizationResponseMode;
  nonce?: string;
  code_challenge_method?: CodeChallengeMethod;
  code_challenge?: string;
  audience?: string;
  scope?: string;
  organization?: string;
  max_age?: number;
}

export async function silentAuth({
  ctx,
  client,
  session,
  redirect_uri,
  state,
  nonce,
  code_challenge_method,
  code_challenge,
  audience,
  scope,
  response_type,
  response_mode,
  organization,
  max_age,
}: SilentAuthParams) {
  const { env } = ctx;
  const redirectURL = new URL(redirect_uri);
  const originUrl = `${redirectURL.protocol}//${redirectURL.host}`;

  // Determine if we should use iframe/postMessage or redirect
  // web_message response_mode means the request came from an iframe
  const useIframeResponse =
    response_mode === AuthorizationResponseMode.WEB_MESSAGE;

  // Helper function to handle login required scenarios
  async function handleLoginRequired(description: string = "Login required") {
    const headers = new Headers();

    // Only log and clear the session cookie if there was actually a session
    if (session) {
      logMessage(ctx, client.tenant.id, {
        type: LogTypes.FAILED_SILENT_AUTH,
        description,
      });

      const clearCookies = clearAuthCookie(client.tenant.id, ctx.var.host);
      clearCookies.forEach((cookie) => {
        headers.append("set-cookie", cookie);
      });
    }

    // For web_message response_mode (iframe), use postMessage
    if (useIframeResponse) {
      return renderAuthIframe(
        ctx,
        originUrl,
        JSON.stringify({
          error: "login_required",
          error_description: description,
          state,
        }),
        headers,
      );
    }

    // OIDC Core 3.1.2.6: error responses MUST use the same response_mode
    // the client requested for success. form_post → POST the params to the
    // redirect_uri; otherwise 302 with query (code) or fragment (token).
    const errorParams: Record<string, string> = {
      error: "login_required",
      error_description: description,
    };
    if (state) errorParams.state = state;

    if (response_mode === AuthorizationResponseMode.FORM_POST) {
      return formPostResponse(redirect_uri, errorParams, headers);
    }

    const errorUrl = new URL(redirect_uri);
    if (shouldUseFragment(response_type, response_mode)) {
      errorUrl.hash = new URLSearchParams(errorParams).toString();
    } else {
      for (const [k, v] of Object.entries(errorParams)) {
        errorUrl.searchParams.set(k, v);
      }
    }

    // Keep the Headers object so each Set-Cookie stays a separate field;
    // headers.get() would join them into one comma-separated value.
    headers.set("Location", errorUrl.toString());
    return new Response(null, { status: 302, headers });
  }

  // OIDC Core 3.1.2.6: emit consent_required / interaction_required /
  // access_denied in the same response mode the client requested. Does not
  // clear the session cookie — the session itself is still valid; the user
  // only has to finish an interactive step (consent, MFA) that prompt=none
  // can't show, or a post-login action refused this request.
  function handleInteractionRequired(
    error:
      | "consent_required"
      | "interaction_required"
      | "access_denied"
      | "login_required",
    description: string,
  ) {
    if (useIframeResponse) {
      return renderAuthIframe(
        ctx,
        originUrl,
        JSON.stringify({
          error,
          error_description: description,
          state,
        }),
      );
    }

    const errorParams: Record<string, string> = {
      error,
      error_description: description,
    };
    if (state) errorParams.state = state;

    if (response_mode === AuthorizationResponseMode.FORM_POST) {
      return formPostResponse(redirect_uri, errorParams, new Headers());
    }

    const errorUrl = new URL(redirect_uri);
    if (shouldUseFragment(response_type, response_mode)) {
      errorUrl.hash = new URLSearchParams(errorParams).toString();
    } else {
      for (const [k, v] of Object.entries(errorParams)) {
        errorUrl.searchParams.set(k, v);
      }
    }

    return new Response(null, {
      status: 302,
      headers: { Location: errorUrl.toString() },
    });
  }

  // Check if session is valid
  const isSessionExpired =
    !session ||
    (session?.expires_at && new Date(session.expires_at) < new Date()) ||
    (session?.idle_expires_at &&
      new Date(session.idle_expires_at) < new Date());

  // OIDC Core 3.1.2.1: If max_age is present and session is older than max_age,
  // we must return login_required error for silent auth
  const isSessionTooOld =
    session &&
    max_age !== undefined &&
    Date.now() - new Date(session.authenticated_at).getTime() > max_age * 1000;

  if (isSessionExpired || isSessionTooOld) {
    return handleLoginRequired();
  }

  // This client holds tokens for another user than the session's own. Renewing
  // silently would swap the identity under the application, so it has to ask
  // for a login, which continues as the session's user. The session itself is
  // fine and stays.
  if (sessionImpersonation(session, client.client_id)) {
    const description = "An impersonated login can't be renewed silently";
    logMessage(ctx, client.tenant.id, {
      type: LogTypes.FAILED_SILENT_AUTH,
      description,
      impersonation: await sessionImpersonationContext(
        ctx,
        client.tenant.id,
        session,
        client.client_id,
      ),
    });
    return handleInteractionRequired("login_required", description);
  }

  const sessionUser = await env.data.users.get(
    client.tenant.id,
    session.user_id,
  );

  if (!sessionUser) {
    console.error("User not found", session.user_id);
    return handleLoginRequired("User not found");
  }
  if (isBlockedLinkedUser(sessionUser)) {
    return handleLoginRequired("User is blocked");
  }

  // Resolve to the cluster *root*, not one hop: a token whose `sub` names a
  // mid-chain identity reads downstream as a different person (issue #1250).
  let user = await resolvePrimaryUser(
    env.data.users,
    client.tenant.id,
    sessionUser,
  );

  // Still linked after resolving means the chain never reached a root —
  // dangling, cyclic, or deeper than the cap. Refuse rather than mint a token
  // for a non-canonical identity.
  if (user.linked_to) {
    console.error("Linked primary user not found", sessionUser.linked_to);
    return handleLoginRequired("User not found");
  }

  ctx.set("user_id", user.user_id);

  // A session that does not show the sign-in the account's domain requires,
  // such as one from before the domain was enforced, is no session.
  const workspace = await checkWorkspacePolicy(ctx, client.tenant.id, {
    user,
    sessionId: session.id,
  });
  if (workspace.status === "denied") {
    return handleLoginRequired(WORKSPACE_SIGN_IN_REQUIRED);
  }

  // MFA gate (#1668): when the tenant requires MFA, only a session that
  // completed MFA may get tokens without interaction. This also refuses
  // sessions from before the tenant turned MFA on.
  const { checkMfaRequired } = await import("./mfa");
  const { isBrowserRememberedForMfa } = await import("./remember-browser");
  const mfaCheck = await checkMfaRequired(ctx, client.tenant.id, user.user_id);
  // A browser remembered after an earlier MFA counts too, when the tenant
  // allows remembering (#1670). This is the tenant policy only: MFA required
  // by a post-login action is checked when the actions run, further down.
  if (
    mfaCheck.required &&
    !sessionSatisfiesMfa(session, user.user_id) &&
    !(await isBrowserRememberedForMfa(ctx, {
      tenant: client.tenant,
      userId: user.user_id,
    }))
  ) {
    logMessage(ctx, client.tenant.id, {
      type: LogTypes.FAILED_SILENT_AUTH,
      description: "Multi-factor authentication required",
    });
    return handleInteractionRequired(
      "interaction_required",
      "Multi-factor authentication required",
    );
  }

  ctx.set("username", user.email);
  ctx.set("connection", user.connection);

  // Fetch organization if specified
  let organizationEntity;
  if (organization) {
    organizationEntity = await env.data.organizations.get(
      client.tenant.id,
      organization,
    );

    if (!organizationEntity) {
      return handleLoginRequired("Organization not found");
    }
  }

  // Audience is pre-stamped on the /authorize request (tenant default_audience
  // applied there, not here), so this is already the effective value.
  const effectiveAudience = audience;
  let calculatedScopes = scope || "";
  let calculatedPermissions: string[] = [];
  let calculatedClaims: TokenAuthorizationClaims = {};
  let calculatedTokenLifetime: number | undefined;

  if (effectiveAudience) {
    try {
      const scopesAndPermissions = await calculateScopesAndPermissions(ctx, {
        tenantId: client.tenant.id,
        clientId: client.client_id,
        audience: effectiveAudience,
        requestedScopes: scope?.split(" ") || [],
        // Use resolved org ID to ensure membership check works with org names
        organizationId: organizationEntity?.id,
        userId: user.user_id,
      });
      calculatedScopes = scopesAndPermissions.scopes.join(" ");
      calculatedPermissions = scopesAndPermissions.permissions;
      calculatedClaims = {
        ...(scopesAndPermissions.groups
          ? { groups: scopesAndPermissions.groups }
          : {}),
        ...(scopesAndPermissions.roles
          ? { roles: scopesAndPermissions.roles }
          : {}),
      };

      // Use token_lifetime_for_web for SPA clients, token_lifetime for all others
      calculatedTokenLifetime =
        client.app_type === "spa" && scopesAndPermissions.token_lifetime_for_web
          ? scopesAndPermissions.token_lifetime_for_web
          : scopesAndPermissions.token_lifetime;
    } catch (error: any) {
      // Check for 403 errors from org membership validation or scope validation
      if (error?.statusCode === 403 || error?.status === 403) {
        const errorDescription =
          error?.body?.error_description || error?.message || "Access denied";
        return handleLoginRequired(errorDescription);
      }
      throw error;
    }
  } else if (organizationEntity) {
    // No audience but organization specified - still need to validate access
    const canAccess = await userCanAccessOrganization(
      ctx,
      client.tenant.id,
      user.user_id,
      organizationEntity.id,
    );

    if (!canAccess) {
      return handleLoginRequired(
        "User is not a member of the specified organization",
      );
    }
  }

  // Third-party consent gate: silent auth must not silently upgrade scopes
  // for a third-party client. If the user has not previously consented to
  // every non-basic requested scope, return consent_required so the SPA
  // can fall back to an interactive flow that surfaces the consent screen.
  if (!client.is_first_party) {
    const requestedScopes = scope?.split(" ").filter(Boolean) ?? [];
    const missing = await getMissingConsentScopes(ctx, {
      tenantId: client.tenant.id,
      userId: user.user_id,
      clientId: client.client_id,
      requestedScopes,
    });
    if (missing.length > 0) {
      return handleInteractionRequired(
        "consent_required",
        `Consent required for scope(s): ${missing.join(" ")}`,
      );
    }
  }

  // Propagate the auth_connection so downstream hooks (e.g.
  // onExecuteCredentialsExchange triggered by the SPA's subsequent /oauth/token
  // call) receive the connection the user originally authenticated with.
  // Prefer the original login session's auth_connection (the exact value used
  // at authentication time); fall back to the resolved primary user's
  // connection, which silent auth always operates on.
  let originalLoginSession: LoginSession | null | undefined;
  if (session.login_session_id) {
    originalLoginSession = await env.data.loginSessions.get(
      client.tenant.id,
      session.login_session_id,
    );
  }
  // Silent auth always operates on the resolved primary user, so user.connection
  // is an acceptable fallback when the original session didn't record one.
  const auth_connection = resolveConnectionName({
    loginSession: originalLoginSession,
    user,
  });

  // Create a new login session for this silent auth flow
  const loginSession = await env.data.loginSessions.create(client.tenant.id, {
    csrf_token: nanoid(),
    authParams: {
      client_id: client.client_id,
      audience,
      scope,
      state,
      nonce,
      response_type,
      redirect_uri,
      organization,
      max_age,
      // What post-login actions see as `event.transaction.prompt`.
      prompt: "none",
    },
    expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(), // 5 minutes
    session_id: session.id,
    ...(auth_connection ? { auth_connection } : {}),
    // Carry auth_strategy along the login-session chain. The session is
    // re-pointed at this login session below, so without the copy the
    // strategy recorded at interactive login would be lost on the first
    // silent renewal (and recoverSessionAuthStrategy would find nothing).
    ...(originalLoginSession?.auth_strategy
      ? { auth_strategy: originalLoginSession.auth_strategy }
      : {}),
    ip: ctx.var.ip,
    useragent: ctx.var.useragent,
  });

  // OIDC Core 2.1: auth_time is required when max_age was used in authorization request
  const auth_time =
    max_age !== undefined
      ? Math.floor(new Date(session.authenticated_at).getTime() / 1000)
      : undefined;

  const tokenAuthParams = {
    client_id: client.client_id,
    audience,
    code_challenge_method,
    code_challenge,
    scope: calculatedScopes,
    state,
    nonce,
    response_type,
    redirect_uri,
    max_age,
  };

  // Post-login actions run for a silent authentication as they do for an
  // interactive login, so a rule an action enforces (deny, require MFA, add
  // claims) holds for every way of getting tokens. Nothing can be shown here:
  // what would need the user is answered with an error instead, and the
  // session itself is left as it is.
  const actions = await postLoginActionsForSilentAuth(
    ctx,
    env.data,
    client.tenant.id,
    user,
    loginSession,
    {
      client,
      authParams: tokenAuthParams,
      authStrategy: loginSession.auth_strategy,
      authConnection: auth_connection,
      // The organization the tokens below are issued for.
      organization: organizationEntity
        ? { id: organizationEntity.id, name: organizationEntity.name }
        : undefined,
    },
  );
  if (actions.status !== "ok") {
    logMessage(ctx, client.tenant.id, {
      type: LogTypes.FAILED_SILENT_AUTH,
      description: actions.description,
      ...(ctx.var.action_execution_id
        ? { execution_id: ctx.var.action_execution_id }
        : {}),
    });
    return handleInteractionRequired(actions.status, actions.description);
  }
  // The actions may have made the account a protected one, by linking the user
  // or changing its email.
  const afterActions = await checkWorkspacePolicy(ctx, client.tenant.id, {
    user: actions.user,
    sessionId: session.id,
  });
  if (afterActions.status === "denied") {
    return handleLoginRequired(WORKSPACE_SIGN_IN_REQUIRED);
  }
  user = actions.user;

  const tokenResponseOptions = {
    client,
    authParams: tokenAuthParams,
    user,
    session_id: session.id,
    auth_time,
    permissions: calculatedPermissions,
    ...calculatedClaims,
    organization: organizationEntity,
    token_lifetime: calculatedTokenLifetime,
  };

  // Create authentication tokens, code, or both (hybrid).
  const responseTypeTokens = response_type.split(" ");
  const wantsCode = responseTypeTokens.includes("code");
  const wantsIdToken = responseTypeTokens.includes("id_token");
  const wantsAccessToken = responseTypeTokens.includes("token");
  const isHybrid = wantsCode && (wantsIdToken || wantsAccessToken);

  let tokenResponse: Record<string, unknown>;
  if (response_type === AuthorizationResponseType.CODE) {
    tokenResponse = await createCodeData(ctx, {
      user,
      client,
      authParams: tokenResponseOptions.authParams,
      login_id: loginSession.id,
    });
  } else if (isHybrid) {
    // Hybrid: issue the code first so c_hash can be computed inside
    // createAuthTokens (mirrors completeLogin in common.ts).
    const codeData = await createCodeData(ctx, {
      user,
      client,
      authParams: tokenResponseOptions.authParams,
      login_id: loginSession.id,
    });
    const tokens = await createAuthTokens(ctx, {
      ...tokenResponseOptions,
      code: codeData.code,
    });
    tokenResponse = {
      ...tokens,
      code: codeData.code,
      state: codeData.state,
    };
  } else {
    tokenResponse = await createAuthTokens(ctx, tokenResponseOptions);
  }

  // Update session idle timeout using tenant settings
  const newIdleExpiresAt = client.tenant.idle_session_lifetime
    ? new Date(
        Date.now() + client.tenant.idle_session_lifetime * 60 * 60 * 1000,
      ).toISOString()
    : undefined;

  await env.data.sessions.update(client.tenant.id, session.id, {
    used_at: new Date().toISOString(),
    last_interaction_at: new Date().toISOString(),
    login_session_id: loginSession.id,
    device: {
      ...session.device,
      last_ip: ctx.var.ip || "",
      last_user_agent: ctx.var.useragent || "",
    },
    idle_expires_at: newIdleExpiresAt,
    // A client that joins the session silently participates in it like one
    // that went through the interactive flow (common.ts does the same), so
    // back-channel logout has to notify it when the session ends.
    ...(!session.clients.includes(client.client_id) && {
      clients: [...session.clients, client.client_id],
    }),
  });

  // Keep the login_session alive as long as the session is active. The
  // session now points at this login session (auth_strategy/auth_connection
  // recovery reads it back), so it must survive cleanup for the session's
  // whole remaining lifetime — fall back to the session's absolute expiry
  // when the tenant has no idle_session_lifetime.
  const keepAliveMs = Math.max(
    newIdleExpiresAt ? new Date(newIdleExpiresAt).getTime() : 0,
    session.expires_at ? new Date(session.expires_at).getTime() : 0,
  );
  if (keepAliveMs > Date.now()) {
    await env.data.loginSessions.update(client.tenant.id, loginSession.id, {
      expires_at: new Date(keepAliveMs).toISOString(),
    });
  }

  // Log successful authentication
  logMessage(ctx, client.tenant.id, {
    type: LogTypes.SUCCESS_SILENT_AUTH,
    description: "Successful silent authentication",
    ...(ctx.var.action_execution_id
      ? { execution_id: ctx.var.action_execution_id }
      : {}),
  });

  // Set response headers
  const headers = new Headers();
  const cookies = serializeAuthCookie(
    client.tenant.id,
    session.id,
    ctx.var.host,
  );
  cookies.forEach((cookie) => {
    headers.append("set-cookie", cookie);
  });

  // For web_message response_mode (iframe), use postMessage
  if (useIframeResponse) {
    return renderAuthIframe(
      ctx,
      originUrl,
      JSON.stringify({
        ...tokenResponse,
        state,
      }),
      headers,
    );
  }

  // Emit only the fields the requested response_type actually carries — mirrors
  // createFrontChannelAuthResponse so that, for example, hybrid `code id_token`
  // doesn't leak the internally-issued access_token into the redirect.
  const successParams: Record<string, string> = {};
  const code = tokenResponse.code;
  const access_token = tokenResponse.access_token;
  const id_token = tokenResponse.id_token;
  if (wantsCode && typeof code === "string") {
    successParams.code = code;
  }
  if (typeof access_token === "string") {
    if (wantsAccessToken) {
      successParams.access_token = access_token;
      if (typeof tokenResponse.token_type === "string") {
        successParams.token_type = tokenResponse.token_type;
      }
      if (typeof tokenResponse.expires_in === "number") {
        successParams.expires_in = String(tokenResponse.expires_in);
      }
    }
    if (wantsIdToken && typeof id_token === "string") {
      successParams.id_token = id_token;
    }
  }
  if (state) successParams.state = state;
  if ((wantsAccessToken || wantsIdToken) && scope) successParams.scope = scope;

  if (response_mode === AuthorizationResponseMode.FORM_POST) {
    return formPostResponse(redirect_uri, successParams, headers);
  }

  const successUrl = new URL(redirect_uri);
  if (shouldUseFragment(response_type, response_mode)) {
    successUrl.hash = new URLSearchParams(successParams).toString();
  } else {
    for (const [k, v] of Object.entries(successParams)) {
      successUrl.searchParams.set(k, v);
    }
  }

  // Keep the Headers object so each Set-Cookie stays a separate field.
  headers.set("Location", successUrl.toString());
  return new Response(null, { status: 302, headers });
}
