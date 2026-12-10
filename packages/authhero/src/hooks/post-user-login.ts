import { Context } from "hono";
import {
  DataAdapters,
  LogTypes,
  LoginSession,
  LoginSessionState,
  Strategy,
  StrategyType,
  User,
} from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../types";
import { EnrichedClient } from "../helpers/client";
import { logMessage } from "../helpers/logging";
import { stripInternalUserFields } from "../helpers/hook-user-payload";
import {
  failLoginSession,
  startLoginSessionContinuation,
  startLoginSessionHook,
} from "../authentication-flows/common";
import { HTTPException } from "hono/http-exception";
import { JSONHTTPException } from "../errors/json-http-exception";
import { isFormHook, handleFormHook } from "./formhooks";
import { resolvePrimaryUser } from "../helpers/users";
import { isPageHook, handlePageHook } from "./pagehooks";
import { isTemplateHook, handleTemplateHook } from "./templatehooks";
import {
  isCodeHook,
  isFailClosedHook,
  handleCodeHook,
  persistActionExecution,
  thrownOutcome,
  unavailableOutcome,
  HandleCodeHookOutcome,
} from "./codehooks";
import { HookEvent } from "../types/Hooks";
import { invokeHooks } from "./webhooks";
import { createTokenAPI } from "./helpers/token-api";
import { createPostLoginUserApi } from "./helpers/post-login-account-linking";
import {
  LoginAuthorization,
  resolveLoginAuthorization,
} from "../helpers/effective-authorization";
import { userCanAccessOrganization } from "../helpers/scopes-permissions";
import { RequestedOrganization } from "../helpers/requested-organization";
import {
  createActionUsersApi,
  createExternalConnectionLookup,
} from "./helpers/action-users";
import {
  resolveLinkCandidates,
  toLinkCandidates,
} from "../helpers/link-candidates";
import {
  getConnectionInfo,
  resolveConnectionName,
} from "../helpers/connection";
import { waitUntil } from "../helpers/wait-until";
import {
  LoginSessionEventType,
  MfaRequiredByAction,
  PostLoginActionClaims,
  readLoginSessionData,
} from "../state-machines/login-session";
import {
  FinalizedLoginSessionError,
  updateLoginSessionData,
} from "../state-machines/login-session-data";
import { sessionSatisfiesMfa } from "../helpers/session-mfa";
import { getPrivateBrowsingCookie } from "../utils/cookies";
import { stripSessionTransferToken } from "../utils/session-transfer-token";

// Type guard for webhook hooks
function isWebHook(hook: any): hook is { url: string; enabled: boolean } {
  return typeof hook.url === "string";
}

/**
 * Builds an enhanced event object with Auth0-compatible properties for
 * `ctx.env.hooks.onExecutePostLogin`. The shape mirrors Auth0's post-login
 * action `event` parameter so the same action code runs on both platforms.
 */
async function buildEnhancedEventObject(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  data: DataAdapters,
  tenant_id: string,
  user: User,
  loginSession: LoginSession,
  params: {
    client: EnrichedClient;
    authParams?: any;
    authStrategy?: { strategy: string; strategy_type: string };
    /** The resolved connection name actually used to authenticate. */
    connection?: string;
    /** The organization the login's tokens are issued for. */
    organization?: RequestedOrganization;
  },
) {
  // The connection actually used to authenticate is resolved once in
  // `postUserLoginHook` (session sources first, the primary identity's
  // `user.connection` only as a last resort) and passed in here, so the hook
  // event and the success log can never drift apart.
  const connectionName = params.connection;

  // Get connection information
  const connectionInfo = await getConnectionInfo(
    ctx,
    tenant_id,
    connectionName,
    user,
  );

  // Get organization information if available
  let organizationInfo:
    | {
        id: string;
        name: string;
        display_name: string;
        metadata: Record<string, unknown>;
      }
    | undefined = undefined;
  try {
    const requestedOrganization =
      params.organization?.id ?? loginSession.authParams?.organization;
    if (requestedOrganization) {
      const org = await data.organizations.get(
        tenant_id,
        requestedOrganization,
      );
      if (org) {
        organizationInfo = {
          id: org.id,
          name: org.name,
          display_name: org.display_name || org.name,
          metadata: org.metadata || {},
        };
      }
    }
  } catch (error) {
    console.error("Error fetching organization info:", error);
  }

  // The user's roles in this login's scope (#1883): tenant-level roles, direct
  // and from groups, plus for an organization login that organization's
  // roles, direct and from groups. Resolved by the same code that computes
  // the permissions of the login's tokens, under the same organization, so
  // `roles` lists the roles the tokens draw permissions from. It is not
  // filtered by audience; the token's permissions are.
  // Organization roles only count when the user may get tokens for the
  // organization, the gate token issuance applies (membership, or access to
  // every organization). Some hook call sites run before that gate.
  let authorization: LoginAuthorization = { roles: [], role_assignments: [] };
  try {
    // The organization of the login's tokens when the caller resolved it,
    // otherwise the one the login session asked for.
    const tokenOrganizationId = params.organization?.id ?? organizationInfo?.id;
    const organizationId =
      tokenOrganizationId &&
      (await userCanAccessOrganization(
        ctx,
        tenant_id,
        user.user_id,
        tokenOrganizationId,
      ))
        ? tokenOrganizationId
        : undefined;
    authorization = await resolveLoginAuthorization(data, {
      tenantId: tenant_id,
      userId: user.user_id,
      organizationId,
    });
  } catch (error) {
    console.error("Error fetching user roles:", error);
  }

  // Get countryCode from context (set by clientInfoMiddleware)
  const countryCode = ctx.var?.countryCode;
  const ip = ctx.var?.ip;
  const userAgent = ctx.var?.useragent;

  return {
    // AuthHero specific
    ctx,

    // Auth0 compatible properties
    client: params.client,
    user: stripInternalUserFields(user),
    request: {
      asn: undefined, // ASN not available in current context variables
      ip: ip || "",
      user_agent: userAgent,
      method: ctx.req.method,
      // Authentication may finish on a callback or /authorize/resume request.
      // Keep the original /authorize parameters available to post-login hooks.
      url:
        loginSession.authorization_url ||
        stripSessionTransferToken(ctx.req.url),
      geoip: {
        cityName: undefined,
        continentCode: undefined,
        countryCode: countryCode || undefined,
        countryName: undefined,
        latitude: undefined,
        longitude: undefined,
        timeZone: undefined,
      },
    },
    transaction: {
      id: loginSession.id, // Transaction ID - same as login session ID
      locale: loginSession.authParams?.ui_locales || "en",
      login_hint: undefined, // Not available in current authParams
      prompt: loginSession.authParams?.prompt,
      redirect_uri: loginSession.authParams?.redirect_uri,
      requested_scopes: loginSession.authParams?.scope?.split(" ") || [],
      response_mode: loginSession.authParams?.response_mode,
      response_type: loginSession.authParams?.response_type,
      state: loginSession.authParams?.state,
      ui_locales: loginSession.authParams?.ui_locales,
    },
    scope: params.authParams?.scope || "",
    grant_type: params.authParams?.grant_type || "",
    audience: params.authParams?.audience,

    // Additional Auth0 event properties
    authentication: {
      methods: [
        {
          name: user.is_social ? "federated" : "pwd",
          timestamp: new Date().toISOString(),
        },
      ],
    },
    // `roles` is Auth0's shape; `role_assignments` is an AuthHero extension.
    authorization,
    connection: connectionInfo ?? {
      id: connectionName || Strategy.USERNAME_PASSWORD,
      name: connectionName || Strategy.USERNAME_PASSWORD,
      strategy: params.authStrategy?.strategy || user.provider || "auth0",
    },
    organization: organizationInfo,
    resource_server: params.authParams?.audience
      ? {
          identifier: params.authParams.audience,
        }
      : undefined,
    stats: {
      logins_count: user.login_count || 0,
    },
    tenant: {
      id: tenant_id,
    },
    session: {
      id: loginSession.id,
      created_at: loginSession.created_at,
      authenticated_at: new Date().toISOString(),
      clients: [
        {
          client_id: params.client.client_id,
        },
      ],
      device: {
        initial_ip: ip,
        initial_user_agent: userAgent,
        last_ip: user.last_ip || ip,
        last_user_agent: userAgent,
      },
      // Present when the session was created from a session_transfer_token.
      // The parent is identified by its rotation family, which stays the same
      // as the refresh token rotates.
      session_transfer: ctx.var?.session_transfer
        ? {
            client_id: ctx.var.session_transfer.client_id,
            parent_refresh_token: { id: ctx.var.session_transfer.family_id },
          }
        : undefined,
    },
    // Only on the login that redeemed a session_transfer_token.
    session_transfer_token: ctx.var?.session_transfer_token,
  };
}

/**
 * Fold one `api.multifactor.enable(provider, options)` call into the request
 * collected so far for this login.
 *
 * Conservative by design (issue #1670): once any action has required MFA it
 * stays required. `"none"` is a no-op rather than Auth0's "skip MFA", so it can
 * never remove MFA required by the tenant policy or by another action. Every
 * other provider, including ones AuthHero has no specific support for (e.g.
 * "duo"), requires MFA with any factor the tenant has enabled. The browser may
 * only be remembered when every enabling call allowed it.
 */
export function mergeMfaRequest(
  current: MfaRequiredByAction | undefined,
  provider: unknown,
  options: unknown,
): MfaRequiredByAction | undefined {
  const name = typeof provider === "string" && provider ? provider : "any";
  if (name === "none") return current;
  const allowRememberBrowser =
    typeof options === "object" &&
    options !== null &&
    "allowRememberBrowser" in options &&
    options.allowRememberBrowser === true;
  return {
    provider: name,
    allow_remember_browser: current
      ? current.allow_remember_browser && allowRememberBrowser
      : allowRememberBrowser,
  };
}

/** The human-readable reason carried by a denial, for the failed-login log. */
function httpExceptionReason(err: HTTPException): string {
  try {
    const body: unknown = JSON.parse(err.message);
    if (typeof body === "object" && body !== null) {
      if (
        "error_description" in body &&
        typeof body.error_description === "string"
      ) {
        return body.error_description;
      }
      if ("message" in body && typeof body.message === "string") {
        return body.message;
      }
    }
  } catch {
    // Not a JSON body: use the message as is.
  }
  return err.message || "access_denied";
}

/**
 * Make the claims post-login actions set available to the tokens of this
 * login: on the request for tokens minted right away (implicit / hybrid) and
 * on the login session for the authorization-code exchange. Claims left on
 * the session by an earlier run of the hooks are cleared when none are set.
 */
async function storeActionClaims(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  tenantId: string,
  loginSession: LoginSession | undefined,
  claims: PostLoginActionClaims,
): Promise<void> {
  // Set even when no claims were set: tokens minted in this request must
  // reflect this run, not claims on a login-session object read before it.
  ctx.set("post_login_action_claims", claims);
  if (!loginSession) return;
  const hasClaims = Boolean(claims.access_token || claims.id_token);
  const stored = readLoginSessionData(loginSession.state_data).action_claims;
  if (!hasClaims && !stored) return;
  try {
    const written = await updateLoginSessionData(
      ctx.env.data.loginSessions,
      tenantId,
      loginSession.id,
      {
        type: LoginSessionEventType.UPDATE_CONTEXT,
        data: { action_claims: hasClaims ? claims : undefined },
      },
    );
    if (!written) {
      throw new Error(
        `Failed to store post-login action claims on login session ${loginSession.id}`,
      );
    }
  } catch (err) {
    // An expired login session being completed can't be written to. No code
    // exchange follows from it; the request variable covers tokens minted in
    // this request. Any other failure fails the login rather than letting the
    // code exchange issue tokens without the claims.
    if (!(err instanceof FinalizedLoginSessionError)) throw err;
    console.warn("Post-login action claims not stored:", err.message);
  }
}

/**
 * Whether the MFA a post-login action required is already met for `user`, so
 * no challenge is owed for this login.
 */
async function actionMfaAlreadySatisfied(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  tenantId: string,
  sessionId: string | undefined,
  request: MfaRequiredByAction,
  user: User,
): Promise<boolean> {
  // The browser session already completed MFA for this same user (#1668):
  // the action's requirement is met, so don't send the user round again.
  if (sessionId) {
    const session = await ctx.env.data.sessions.get(tenantId, sessionId);
    if (session && sessionSatisfiesMfa(session, user.user_id)) {
      return true;
    }
  }
  // A remembered browser satisfies the action when it allowed that (#1670).
  const tenant = await ctx.env.data.tenants.get(tenantId);
  if (tenant) {
    const { isBrowserRememberedForMfa } =
      await import("../authentication-flows/remember-browser");
    if (
      await isBrowserRememberedForMfa(ctx, {
        tenant,
        userId: user.user_id,
        actionRequest: request,
      })
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Record an action's MFA request on the login session and, when the login is
 * otherwise ready to complete, send the browser through `/u/continue` so the
 * MFA check in `createFrontChannelAuthResponse` (which runs before post-login
 * hooks) picks the request up and challenges the user.
 *
 * Returns undefined when no redirect is needed: MFA was already verified in
 * this login, or the login session is not in AUTHENTICATED (e.g. the
 * cross-origin ticket path, which authenticates on the later /authorize and
 * runs the MFA check there).
 */
async function requireMfaFromAction(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  tenantId: string,
  loginSession: LoginSession,
  request: MfaRequiredByAction,
  user: User,
): Promise<Response | undefined> {
  // The identity the hooks settled on: the primary when any hook linked the
  // account (resolved again here because a link made through the data adapter
  // by the env hook isn't reflected in `user`). The MFA screens read the user
  // from the login session, so point it at that identity: the challenge must
  // use the primary's factors, as the tokens will carry the primary's `sub`.
  user = await resolvePrimaryUser(
    ctx.env.data.users,
    tenantId,
    (await ctx.env.data.users.get(tenantId, user.user_id)) ?? user,
  );
  await updateLoginSessionData(
    ctx.env.data.loginSessions,
    tenantId,
    loginSession.id,
    {
      type: LoginSessionEventType.UPDATE_CONTEXT,
      data: { mfa_required_by_action: request },
    },
    { user_id: user.user_id },
  );
  const current = await ctx.env.data.loginSessions.get(
    tenantId,
    loginSession.id,
  );
  if (
    !current ||
    current.state !== LoginSessionState.AUTHENTICATED ||
    readLoginSessionData(current.state_data).mfa_verified
  ) {
    return undefined;
  }
  if (
    await actionMfaAlreadySatisfied(
      ctx,
      tenantId,
      current.session_id,
      request,
      user,
    )
  ) {
    return undefined;
  }
  const continueUrl = `/u2/continue?state=${encodeURIComponent(loginSession.id)}`;
  await startLoginSessionContinuation(ctx, tenantId, current, [], continueUrl);
  return new Response(null, {
    status: 302,
    headers: { location: continueUrl },
  });
}

interface PostUserLoginParams {
  client?: EnrichedClient;
  authParams?: any;
  authStrategy?: { strategy: string; strategy_type: string };
  /** The connection name actually used to authenticate. */
  authConnection?: string;
  /**
   * The organization the login's tokens are issued for, as resolved by the
   * caller. Actions see this organization's roles, so pass the value used for
   * token issuance. Without it the organization is read from the login
   * session's authParams.
   */
  organization?: RequestedOrganization;
  /**
   * True when the login completed by reusing an existing SSO session
   * rather than fresh credentials. Page hooks (e.g. impersonate) only
   * interrupt fresh logins.
   */
  sessionReused?: boolean;
}

/**
 * What the post-login actions asked for when they ran for silent
 * authentication (`prompt=none`), where no page can be shown and nothing can
 * be redirected. Filled in by `runPostUserLoginHooks` instead of acting on it.
 */
interface SilentPostLoginRun {
  /** `api.multifactor.enable(...)` calls, merged. */
  mfaRequest?: MfaRequiredByAction;
  /** Set when an action asked for a step that needs the browser. */
  interactionRequired?: string;
  /** Set when an action refused the login. */
  deniedReason?: string;
}

/**
 * Checks for post-user-login hooks (form, page, template, code, or webhook)
 * and handles them in that order. Also:
 *  - logs the successful login,
 *  - increments the user's `login_count`.
 *
 * Delivery reliability for `post-user-registration` is the outbox's concern
 * (retry + dead-letter), not the login path's. Recovery of dead-lettered
 * events is a separate admin/cron responsibility so a user's first login
 * can't double-enqueue while the original event is still pending.
 *
 * Returns either the (possibly updated) user or a `Response` when a hook
 * redirects, takes over the login, or renders a form.
 */
export async function postUserLoginHook(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  data: DataAdapters,
  tenant_id: string,
  user: User,
  loginSession?: LoginSession,
  params?: PostUserLoginParams,
): Promise<User | Response> {
  return runPostUserLoginHooks(
    ctx,
    data,
    tenant_id,
    user,
    loginSession,
    params,
  );
}

export type SilentPostLoginResult =
  | { status: "ok"; user: User }
  | { status: "interaction_required" | "access_denied"; description: string };

/**
 * Runs the post-login actions for silent authentication (`prompt=none`): the
 * `ctx.env.hooks.onExecutePostLogin` hook and the tenant's code hooks, with
 * the same event and API an interactive login gives them
 * (`event.transaction.prompt` is `"none"`).
 *
 * Nothing can be shown to the user here, so what an action asks for is
 * reported back instead of acted on:
 *  - `api.access.deny(...)`, a failing `fail_closed` action, or a client
 *    error (4xx `HTTPException`) thrown by `onExecutePostLogin` is
 *    `access_denied`;
 *  - `api.multifactor.enable(...)` is `interaction_required` unless the browser
 *    session already completed MFA for this user, or the browser is remembered
 *    and the action allows that;
 *  - a redirect requested by `onExecutePostLogin` is `interaction_required`.
 *
 * A silent authentication is not a new login: `login_count` and `last_login`
 * stay as they are, no login is logged, and the template, form, page and
 * webhook hooks of the trigger do not run.
 */
export async function postLoginActionsForSilentAuth(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  data: DataAdapters,
  tenant_id: string,
  user: User,
  loginSession: LoginSession,
  params: PostUserLoginParams & { client: EnrichedClient },
): Promise<SilentPostLoginResult> {
  // Silent authentication is a hot path: with no action to run, skip building
  // the event (roles, connection and organization lookups).
  if (!ctx.env.hooks?.onExecutePostLogin) {
    const { hooks } = await data.hooks.list(tenant_id);
    const hasCodeHook = hooks.some(
      (h) => h.trigger_id === "post-user-login" && h.enabled && isCodeHook(h),
    );
    if (!hasCodeHook) {
      return { status: "ok", user };
    }
  }

  const run: SilentPostLoginRun = {};
  let result: User | Response;
  try {
    result = await runPostUserLoginHooks(
      ctx,
      data,
      tenant_id,
      user,
      loginSession,
      params,
      run,
    );
  } catch (err) {
    // Only a refusal by an action is an answer for the client. Anything else
    // (e.g. `onExecutePostLogin` throwing a plain error) fails the request as
    // it does for an interactive login.
    if (run.deniedReason !== undefined) {
      return { status: "access_denied", description: run.deniedReason };
    }
    throw err;
  }

  if (run.interactionRequired !== undefined) {
    return {
      status: "interaction_required",
      description: run.interactionRequired,
    };
  }
  if (result instanceof Response) {
    // No hook that answers with a response runs in a silent pass. Should one
    // ever do, the response can't be shown: fail closed.
    return {
      status: "interaction_required",
      description: "Interaction required",
    };
  }

  if (run.mfaRequest) {
    // The identity the hooks settled on, resolved again as in
    // `requireMfaFromAction`: a session's MFA only counts for its own user.
    const mfaUser = await resolvePrimaryUser(
      data.users,
      tenant_id,
      (await data.users.get(tenant_id, result.user_id)) ?? result,
    );
    if (
      !(await actionMfaAlreadySatisfied(
        ctx,
        tenant_id,
        loginSession.session_id,
        run.mfaRequest,
        mfaUser,
      ))
    ) {
      return {
        status: "interaction_required",
        description: "Multi-factor authentication required",
      };
    }
  }

  return { status: "ok", user: result };
}

async function runPostUserLoginHooks(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  data: DataAdapters,
  tenant_id: string,
  user: User,
  loginSession?: LoginSession,
  params?: PostUserLoginParams,
  /** Set for silent authentication, see `postLoginActionsForSilentAuth`. */
  silent?: SilentPostLoginRun,
): Promise<User | Response> {
  // Determine strategy_type based on explicit auth strategy or user's is_social flag
  // Use authStrategy if provided (actual authentication method), otherwise infer from user
  const strategy_type = params?.authStrategy?.strategy_type
    ? params.authStrategy.strategy_type
    : user.is_social
      ? StrategyType.SOCIAL
      : StrategyType.DATABASE;
  const strategy = params?.authStrategy?.strategy || user.connection || "";
  // The log's `connection` is the connection NAME actually used (e.g.
  // "Okta-Warner"), never the strategy (e.g. "okta") — those only coincide for
  // database/passwordless connections. Session sources win (correct even for
  // linked users / SSO reuse); the primary identity's `user.connection` is the
  // last resort — that fallback is what caused SSO re-issues to mislabel
  // linked-identity logins.
  const connection =
    resolveConnectionName({
      loginSession,
      authConnection: params?.authConnection,
      ctxConnection: ctx.var.connection,
      user,
    }) || "";

  // SUCCESS_LOGIN is emitted in the `finally` below — deferred so we can embed
  // `details.execution_id` when post-login actions ran (matches Auth0's model
  // of reaching executions via tenant logs). The try/finally guarantees the
  // log still fires for early returns (form/page/env-hook redirects) and even
  // if a hook throws, preserving the prior unconditional-emission behavior.
  let executionId: string | null = null;
  // Collected across both hook kinds — the env hook
  // (ctx.env.hooks.onExecutePostLogin) and the tenant's code hooks — and
  // persisted as one execution record in the `finally`. Persisting there
  // rather than inline is what makes the record survive every exit: an env
  // hook or form/page hook that redirects, and a hook that throws.
  const outcomes: HandleCodeHookOutcome[] = [];
  // `api.multifactor.enable(...)` calls from the env hook and code hooks.
  let mfaRequest: MfaRequiredByAction | undefined;
  // Set when a post-login action refused the login (`api.access.deny`, or a
  // fail-closed binding whose action failed). The login is then logged as
  // failed rather than successful.
  let deniedReason: string | undefined;
  try {
    // Update the user's last login info. Deferred off the critical path:
    // nothing in this request reads the result (the in-memory `user` keeps
    // the pre-login values either way), and the row write plus its
    // user-update decorator chain is one of the slowest calls in the login
    // flow.
    const lastLogin = new Date().toISOString();
    const lastIp = ctx.var.ip || "";
    const loginCount = user.login_count + 1;
    // Contract phase of issue #1003: user_activity is the authoritative
    // store for these counters. The users.update fallback only exists for
    // third-party adapters without a userActivity implementation (all
    // in-repo adapters ship one), which keep the legacy columns on users.
    if (silent) {
      // A silent authentication is not a new login: the counters stay.
    } else if (data.userActivity) {
      waitUntil(
        ctx,
        data.userActivity.upsert(tenant_id, user.user_id, {
          last_login: lastLogin,
          last_ip: lastIp,
          login_count: loginCount,
        }),
      );
    } else {
      waitUntil(
        ctx,
        data.users.update(tenant_id, user.user_id, {
          last_login: lastLogin,
          last_ip: lastIp,
          login_count: loginCount,
        }),
      );
    }

    // Build the Auth0-compatible event once. Reused by both the env-hook
    // (ctx.env.hooks.onExecutePostLogin) and the code-hook loop below so user
    // actions see the same `event.client`, `event.connection`, `event.transaction`
    // etc. that Auth0 exposes.
    const enhancedEvent =
      params?.client && params?.authParams && loginSession
        ? await buildEnhancedEventObject(
            ctx,
            data,
            tenant_id,
            user,
            loginSession,
            {
              client: params.client,
              authParams: params.authParams,
              authStrategy: params.authStrategy,
              connection,
              organization: params.organization,
            },
          )
        : null;

    // Trigger any onExecutePostLogin hooks defined in ctx.env.hooks
    if (ctx.env.hooks?.onExecutePostLogin && enhancedEvent && loginSession) {
      let redirectUrl: string | null = null;
      const startedAt = new Date().toISOString();
      // Recorded, then rethrown below: a throwing env hook must still fail the
      // login exactly as before, but it should no longer be invisible.
      let thrown: unknown = null;

      try {
        await ctx.env.hooks.onExecutePostLogin(enhancedEvent, {
          prompt: {
            render: (_formId: string) => {},
          },
          multifactor: {
            enable: (provider, options) => {
              mfaRequest = mergeMfaRequest(mfaRequest, provider, options);
            },
          },
          redirect: {
            sendUserTo: (
              url: string,
              options?: { query?: Record<string, string> },
            ) => {
              const urlObj = new URL(url, ctx.req.url);

              // Add any additional query parameters first, then set the state
              // parameter last so a user-supplied `query.state` can't overwrite
              // the login-session state AuthHero relies on for compatibility.
              if (options?.query) {
                Object.entries(options.query).forEach(([key, value]) => {
                  urlObj.searchParams.set(key, value);
                });
              }
              urlObj.searchParams.set("state", loginSession.id);

              redirectUrl = urlObj.toString();
            },
            encodeToken: (_options: {
              secret: string;
              payload: Record<string, any>;
              expiresInSeconds?: number;
            }): string => {
              // Fail loudly instead of returning placeholder output that action
              // code would mistake for a real signed token.
              throw new Error("redirect.encodeToken is not implemented");
            },
            validateToken: (_options: {
              secret: string;
              tokenParameterName?: string;
            }): Record<string, any> => {
              throw new Error("redirect.validateToken is not implemented");
            },
          },
          token: createTokenAPI(ctx, tenant_id),
        });
      } catch (err) {
        thrown = err;
      }

      // The env hook runs in the worker rather than the sandboxed code
      // executor, so there is no captured console output to attach (`logs`
      // stays empty) and no `api.access.deny` on OnExecutePostLoginAPI to
      // record (`denied` is always false).
      outcomes.push({
        result: {
          action_name: "onExecutePostLogin",
          error: thrown
            ? {
                id: "execution_threw",
                msg: thrown instanceof Error ? thrown.message : String(thrown),
              }
            : null,
          started_at: startedAt,
          ended_at: new Date().toISOString(),
        },
        logs: [],
        denied: false,
      });

      if (thrown) {
        // The env hook has no `api.access.deny`: it refuses a login by
        // throwing a client error. A silent authentication reports that as
        // `access_denied`, since the request may come from a hidden frame that
        // can only read an authorization response.
        if (
          silent &&
          thrown instanceof HTTPException &&
          thrown.status >= 400 &&
          thrown.status < 500
        ) {
          silent.deniedReason = httpExceptionReason(thrown);
        }
        throw thrown;
      }

      // Persist an MFA request before any redirect below: the resume after a
      // hook redirect skips post-login hooks, so this is the only chance to
      // record it. The MFA check on resume then enforces it.
      if (mfaRequest && !silent) {
        await updateLoginSessionData(
          data.loginSessions,
          tenant_id,
          loginSession.id,
          {
            type: LoginSessionEventType.UPDATE_CONTEXT,
            data: { mfa_required_by_action: mfaRequest },
          },
        );
      }

      // A silent authentication can't send the browser anywhere: the caller
      // answers `interaction_required` and no further hooks run, as on the
      // redirect below.
      if (redirectUrl && silent) {
        silent.interactionRequired =
          "A post-login action requires a redirect to complete the login";
        return user;
      }

      // If a redirect was requested, mark session as awaiting hook and return redirect
      if (redirectUrl) {
        await startLoginSessionHook(
          ctx,
          tenant_id,
          loginSession,
          "onExecutePostLogin",
        );
        return new Response(null, {
          status: 302,
          headers: { location: redirectUrl },
        });
      }
    }

    const { hooks } = await data.hooks.list(tenant_id);
    const postLoginHooks = hooks.filter(
      (h: any) => h.trigger_id === "post-user-login",
    );

    // Handle template hooks (execute pre-defined hook functions). These run
    // BEFORE the form/page dispatch below: account-linking may demote the
    // logging-in user to a secondary, and an interrupting form must evaluate
    // its router conditions against — and stamp submitted values onto — the
    // primary identity. Running them after meant a form hook's early return
    // skipped linking entirely on the very login where it should happen.
    // Silent authentication runs the actions (code hooks) only: the template,
    // form, page and webhook hooks below belong to an interactive login.
    const templateHooks = silent
      ? []
      : postLoginHooks.filter((h: any) => h.enabled && isTemplateHook(h));
    for (const hook of templateHooks) {
      if (!isTemplateHook(hook)) continue;
      try {
        user = await handleTemplateHook(
          ctx,
          hook.template_id,
          user,
          hook.metadata,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logMessage(ctx, tenant_id, {
          type: LogTypes.FAILED_HOOK,
          description: `Failed to execute template hook ${hook.template_id}: ${message}`,
          details: {
            template_id: hook.template_id,
            trigger_id: "post-user-login",
            error: message,
          },
        });
      }
    }
    // handleTemplateHook re-fetches by the same user_id, so after a link the
    // returned row is the now-secondary identity — follow linked_to so the
    // form dispatch and token building downstream see the primary.
    user = await resolvePrimaryUser(data.users, tenant_id, user);

    // Handle form hook (redirect) if we have a login session
    if (loginSession && !silent) {
      const formHook = postLoginHooks.find(
        (h: any) => h.enabled && isFormHook(h),
      );
      if (formHook && isFormHook(formHook)) {
        const formResult = await handleFormHook(
          ctx,
          formHook.form_id,
          loginSession,
          user,
          params?.client,
        );
        if (formResult instanceof Response) {
          return formResult;
        }
        // No form interrupt (router fell through to the ending) — continue
        // with the remaining hooks instead of skipping them.
        user = formResult;
      }

      // Handle page hook (redirect) if we have a login session. Skipped on
      // SSO session reuse: pages like impersonate should only interrupt a
      // fresh interactive login, not every silent re-authorization.
      const pageHook = params?.sessionReused
        ? undefined
        : postLoginHooks.find((h: any) => h.enabled && isPageHook(h));
      if (pageHook && isPageHook(pageHook)) {
        const pageResult = await handlePageHook(
          ctx,
          pageHook.page_id,
          loginSession,
          user,
          pageHook.permission_required,
          params?.client,
        );
        if (pageResult instanceof Response) {
          return pageResult;
        }
        user = pageResult;
      }
    }

    // Handle code hooks (execute user-authored code). Code hooks need the full
    // Auth0-compatible event (client, transaction, connection, session, …).
    // If the prerequisites aren't available we skip — same behaviour as
    // ctx.env.hooks.onExecutePostLogin above, and matches Auth0 which won't
    // fire post-login actions without a client and session context.
    const codeHooks = postLoginHooks.filter(
      (h: any) => h.enabled && isCodeHook(h),
    );
    if (enhancedEvent && codeHooks.length > 0) {
      // Programmable account linking (issue #1184). Only tenants that opted in
      // via `metadata.resolve_link_candidates` on a code hook pay the extra
      // user-list query and get `event.link_candidates` — existing code hooks
      // see no behaviour or latency change. `setLinkedTo` is still guarded
      // host-side, so an action can't link to a user outside this set.
      const linkingOptedIn = codeHooks.some(
        (h) => h.metadata?.resolve_link_candidates === true,
      );
      const linkCandidates = linkingOptedIn
        ? await resolveLinkCandidates({
            userAdapter: data.users,
            connectionAdapter: data.connections,
            tenantId: tenant_id,
            user,
          })
        : [];
      // Serialize once; attached per hook below rather than mutated onto the
      // shared event, so only opted-in hooks receive it.
      const serializedCandidates = linkingOptedIn
        ? toLinkCandidates(linkCandidates)
        : [];

      // `api.users.ensure` (issue #1802): create or update users in an
      // `external` connection; setLinkedTo may then link under them.
      const externalConnections = createExternalConnectionLookup(
        data,
        tenant_id,
        Object.keys(ctx.env.STRATEGIES ?? {}),
      );
      const actionUsers = createActionUsersApi({
        ctx,
        data,
        tenantId: tenant_id,
        triggerId: "post-user-login",
        externalConnections,
      });
      const linkingApi = createPostLoginUserApi({
        ctx,
        data,
        tenantId: tenant_id,
        user,
        candidates: linkCandidates,
        ensuredUserIds: actionUsers.ensuredUserIds,
        externalConnections,
      });
      // `api.accessToken` / `api.idToken` (issue #1816): collected across the
      // actions and applied when this login's tokens are minted.
      const accessTokenClaims: Record<string, unknown> = {};
      const idTokenClaims: Record<string, unknown> = {};
      // Verbs the isolate records but this trigger can't act on yet. They are
      // reported on the action's execution result instead of being dropped.
      let unsupportedCalls: string[] = [];
      const unsupported = (name: string) => () => {
        unsupportedCalls.push(name);
      };
      const setClaim =
        (target: Record<string, unknown>) =>
        (claim: unknown, value: unknown) => {
          if (typeof claim === "string" && claim) target[claim] = value;
        };
      const codeHookApi = {
        ...linkingApi.api,
        ...actionUsers.api,
        multifactor: {
          enable: (provider: unknown, options?: unknown) => {
            mfaRequest = mergeMfaRequest(mfaRequest, provider, options);
          },
        },
        accessToken: { setCustomClaim: setClaim(accessTokenClaims) },
        idToken: { setCustomClaim: setClaim(idTokenClaims) },
        access: {
          // Auth0's post-login signature is `deny(reason)`. Earlier type
          // declarations advertised `deny(code, reason)`, so a second string
          // argument is taken as the reason too.
          deny: (first?: unknown, second?: unknown): never => {
            const reason = [second, first].find(
              (v): v is string => typeof v === "string" && v.trim() !== "",
            );
            throw new JSONHTTPException(403, {
              error: "access_denied",
              error_description: reason ?? "Access denied",
            });
          },
        },
        redirect: { sendUserTo: unsupported("redirect.sendUserTo") },
        prompt: { render: unsupported("prompt.render") },
      };

      // Stop the login: the session is marked failed so it can't be resumed,
      // and the denial propagates like a throwing `onExecutePostLogin`.
      const denyLogin = async (
        reason: string,
        err: unknown,
      ): Promise<never> => {
        deniedReason = reason;
        if (silent) silent.deniedReason = reason;
        if (loginSession) {
          try {
            await failLoginSession(
              ctx,
              tenant_id,
              loginSession,
              `post_login_denied: ${reason}`,
            );
          } catch (failErr) {
            console.warn("Failed to mark denied login session:", failErr);
          }
        }
        throw err;
      };

      for (const hook of codeHooks) {
        if (!isCodeHook(hook)) continue;
        const failClosed = isFailClosedHook(hook);
        // Only hooks that opted in see `link_candidates` — otherwise an
        // unrelated action would receive other accounts' ids/emails just
        // because a *different* hook on the same tenant opted in.
        const eventForHook: HookEvent =
          hook.metadata?.resolve_link_candidates === true
            ? { ...enhancedEvent, link_candidates: serializedCandidates }
            : enhancedEvent;
        unsupportedCalls = [];
        let outcome: HandleCodeHookOutcome | null;
        try {
          outcome = await handleCodeHook(
            ctx,
            data,
            hook,
            eventForHook,
            "post-user-login",
            codeHookApi,
          );
          if (!outcome && failClosed) {
            outcome = unavailableOutcome(hook.code_id);
          }
        } catch (err) {
          if (err instanceof HTTPException) {
            // `api.access.deny` (or another blocking call): record the
            // canceled execution, then fail the login.
            outcomes.push(thrownOutcome(hook.code_id, err, true));
            await denyLogin(httpExceptionReason(err), err);
          }
          outcome = thrownOutcome(hook.code_id, err);
        }
        if (!outcome) continue;
        outcomes.push(outcome);

        if (unsupportedCalls.length > 0 && !outcome.result.error) {
          const calls = [...new Set(unsupportedCalls)]
            .map((c) => `api.${c}`)
            .join(", ");
          outcome.result.error = {
            id: "unsupported_api",
            msg: `${calls} is not supported in post-login actions and was ignored`,
          };
          logMessage(ctx, tenant_id, {
            type: LogTypes.FAILED_HOOK,
            description: `Post-login action ${outcome.result.action_name} called ${calls}, which is not supported and was ignored`,
            userId: user.user_id,
          });
        }

        // `metadata.fail_closed` (issue #1816): an action that timed out,
        // failed or threw refuses the login instead of letting it through.
        if (outcome.failure && failClosed) {
          outcome.denied = true;
          await denyLogin(
            outcome.failure,
            new JSONHTTPException(403, {
              error: "access_denied",
              error_description: outcome.failure,
            }),
          );
        }
      }

      // If an action linked the user, re-fetch the resulting primary so
      // downstream token building sees it — matching `handleTemplateHook`.
      // Also re-read when an action ensured the logging-in primary itself
      // (an anchor signing in again), so tokens carry the merged profile.
      const linkedPrimaryId = linkingApi.getLinkedPrimaryId();
      const refreshId =
        linkedPrimaryId && linkedPrimaryId !== user.user_id
          ? linkedPrimaryId
          : actionUsers.ensuredUserIds.has(user.user_id)
            ? user.user_id
            : null;
      if (refreshId) {
        const primary = await data.users.get(tenant_id, refreshId);
        if (primary) user = primary;
      }

      await storeActionClaims(ctx, tenant_id, loginSession, {
        user_id: user.user_id,
        ...(Object.keys(accessTokenClaims).length
          ? { access_token: accessTokenClaims }
          : {}),
        ...(Object.keys(idTokenClaims).length
          ? { id_token: idTokenClaims }
          : {}),
      });
    }

    // Handle webhook hooks (invoke all enabled webhooks)
    const webHooks = silent
      ? []
      : postLoginHooks.filter((h: any) => h.enabled && isWebHook(h));
    await invokeHooks(ctx, webHooks, {
      tenant_id,
      user,
      trigger_id: "post-user-login",
      request: {
        url:
          loginSession?.authorization_url ||
          stripSessionTransferToken(ctx.req.url),
      },
    });

    // An action required MFA (issue #1670): challenge the user before tokens
    // are issued. Hooks have run in full by now, and the resume after MFA
    // does not run them again (see `mfa_required_by_action`).
    if (mfaRequest && silent) {
      // No challenge can be shown: the caller decides whether MFA is owed.
      silent.mfaRequest = mfaRequest;
    } else if (mfaRequest && loginSession) {
      const mfaRedirect = await requireMfaFromAction(
        ctx,
        tenant_id,
        loginSession,
        mfaRequest,
        user,
      );
      if (mfaRedirect) return mfaRedirect;
    }

    // If no form hook, just return the user
    return user;
  } finally {
    if (outcomes.length > 0) {
      try {
        const persistedExecutionId = await persistActionExecution(
          data,
          tenant_id,
          "post-user-login",
          outcomes,
          { logCapture: ctx.env.actionExecutionLogs },
        );
        if (persistedExecutionId) {
          executionId = persistedExecutionId;
          ctx.set("action_execution_id", persistedExecutionId);
        }
      } catch (err) {
        // Bookkeeping must never mask the login's own outcome — neither the
        // returned user/redirect nor an in-flight hook error.
        console.warn("Failed to persist post-login action execution:", err);
      }
    }

    // What the browser sent on /authorize, plus the login page's private
    // browsing probe, so a "login every time" report can be traced to a
    // dropped session cookie (see docs: architecture/session-cookies).
    const sessionCookie = readLoginSessionData(
      loginSession?.state_data,
    ).session_cookie;
    const privateBrowsing = getPrivateBrowsingCookie(ctx.req.header("cookie"));
    const diagnostics = {
      ...(sessionCookie ? { session_cookie: sessionCookie } : {}),
      ...(privateBrowsing !== undefined
        ? { private_browsing: privateBrowsing }
        : {}),
    };
    // A silent authentication is not a login: its caller logs the outcome.
    if (!silent) {
      logMessage(ctx, tenant_id, {
        type: deniedReason ? LogTypes.FAILED_LOGIN : LogTypes.SUCCESS_LOGIN,
        description: deniedReason
          ? `Login for ${user.user_id} denied by a post-login action: ${deniedReason}`
          : `Successful login for ${user.user_id}`,
        userId: user.user_id,
        username: user.email || user.phone_number || user.name,
        client_name: params?.client?.name,
        strategy_type,
        strategy,
        connection,
        audience: params?.authParams?.audience,
        scope: params?.authParams?.scope,
        redirect_uri: params?.authParams?.redirect_uri,
        authorization_url: loginSession?.authorization_url,
        login_session_id: loginSession?.id,
        ...(executionId ? { execution_id: executionId } : {}),
        ...(Object.keys(diagnostics).length ? { diagnostics } : {}),
      });
    }
  }
}
