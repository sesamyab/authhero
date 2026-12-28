import {
  DataAdapters,
  LoginSession,
  RequestAuth,
  SessionTransferProvenance,
} from "@authhero/adapter-interfaces";
import { CountryCode } from "libphonenumber-js";
import { Auth0Client } from "./Auth0Client";
import type { PreferState } from "../middlewares/prefer";
import type { EmbedLoginContext } from "../routes/universal-login/embed";
import type { PostLoginActionClaims } from "../state-machines/login-session";

/**
 * Who acts as whom while a user impersonates another one. Written to the
 * `details.impersonation` of every log entry of the request.
 */
export interface ImpersonationContext {
  /** The signed-in user who acts. */
  impersonator: { user_id: string; email?: string };
  /** The user they act as. */
  user: { user_id: string; email?: string };
}

export type Variables = {
  /**
   * The adapter stack for this request. Read this, not `ctx.env.data`.
   *
   * Route groups compose a per-request stack (`composeAuthData({ ctx, ... })`)
   * that holds request-scoped state: the dedup map, the client-bundle promise
   * and hooks bound to this `ctx`. It lives here rather than on `env` because
   * Cloudflare Workers hand every request in an isolate the same `env`
   * object, so a stack stored there leaks between concurrent requests (#140).
   *
   * Typed as required because `applyConfigMiddleware`, the first middleware
   * of every route group, always sets it (to the startup adapter until a
   * route group composes its own stack). Optional would force a guard on
   * every read for a case that cannot happen behind that middleware; code
   * mounted without it has to set the variable itself. Set it through
   * `setRequestData` so the deprecated `ctx.env.data` alias stays in sync.
   */
  data: DataAdapters;
  /**
   * Raw, uncomposed adapter for this request, installed by middleware that
   * runs before authhero (e.g. `@authhero/multi-tenancy` database isolation).
   * Route groups compose their stack on top of it instead of the startup
   * `dataAdapter`. Never set this to a composed stack: it would be wrapped
   * twice. Read it through `getBaseData`.
   */
  baseData?: DataAdapters;
  /**
   * Management API only: the request stack before platform-scoped rows are
   * hidden from it. Code-hook execution reads this; see `getExecutorData`.
   */
  executorData?: DataAdapters;
  /**
   * Management API only: the request was refused by the tenant's rate limit.
   * Such a request writes no failed-operation log.
   */
  managementRateLimited?: boolean;
  tenant_id: string;
  ip: string;
  client_id?: string;
  user_id?: string;
  username?: string;
  /** Verified account-session caller, captured before account mutations. */
  sessionAuth?: RequestAuth;
  connection?: string;
  body?: any;
  /**
   * Auth0-compatible custom fields submitted by the u2 signup form. Only
   * `ulp-*` keys are stored here so pre-user-registration hooks never receive
   * credentials or unrelated request fields.
   */
  signup_body?: Record<string, unknown>;
  log?: string;
  /**
   * The redirect_uri this request hands to (or redeems with) the upstream
   * IdP of a connection. Set by `resolveConnectionCallbackUrl` when a login
   * starts, and from the stored state when its callback arrives, so both
   * legs use the exact same URL. Read through `getConnectionCallbackUrl`.
   */
  connection_callback_url?: string;
  custom_domain?: string;
  host?: string;
  // This is set by auth middleware
  user?: {
    sub: string;
    tenant_id: string;
    org_name?: string;
    org_id?: string;
    scope?: string;
    aud?: string | string[];
    azp?: string;
    gty?: string;
    jti?: string;
    // RFC 8693: who acts as `sub` (a user, or a client with its client_id)
    act?: { sub: string; client_id?: string };
  };
  /** Set when the request acts for an impersonated user. */
  impersonation?: ImpersonationContext;
  // Organization claims from token (set by auth middleware)
  organization_id?: string;
  org_name?: string;
  // This is used by the hooks
  loginSession?: LoginSession;
  // Set by initJSXRoute when the login session runs embedded in an iframe on
  // the application's site (response_mode=web_message). Drives the
  // frame-ancestors policy and the compact page rendering.
  embedLogin?: EmbedLoginContext;
  // Client info from middleware
  auth0_client?: Auth0Client;
  useragent?: string;
  countryCode?: CountryCode;
  // Parsed RFC 7240 Prefer header tokens, populated by preferMiddleware on the
  // management API. Handlers call `applied(token)` to make the response include
  // a corresponding `Preference-Applied` header.
  prefer?: PreferState;
  // Outbox event ID promises created during this request (for per-request processing).
  // Promises are pushed synchronously so that non-awaited logMessage calls are still captured.
  outboxEventPromises?: Promise<string>[];
  // Promises registered via `waitUntil` on non-Workers runtimes. The outbox
  // middleware awaits these in its finally block so background work (log
  // writes, outbox webhook dispatch) is observable by tests and completes
  // before the process exits.
  backgroundPromises?: Promise<void>[];
  // True when the /oauth/token request authenticated the client via an
  // RFC 7523 `client_assertion` (private_key_jwt or client_secret_jwt). Grant
  // handlers consult this so they can skip the client_secret comparison.
  client_authenticated_via_assertion?: boolean;
  // Set by the action-execution runtime after a trigger fires (post-login,
  // credentials-exchange, …) so the surrounding tenant log (SUCCESS_LOGIN,
  // SUCCESS_EXCHANGE_*, …) can embed `details.execution_id`. Matches Auth0:
  // execution IDs are discovered via tenant logs, then fetched with
  // GET /api/v2/actions/executions/:id.
  action_execution_id?: string;
  // Token claims set by this request's post-login actions, for tokens minted
  // in the same request (implicit / hybrid). The code exchange reads them from
  // the login session instead, where post-login also stores them.
  post_login_action_claims?: PostLoginActionClaims;
  // Per-request Server-Timing measurements accumulated by the data/cache
  // adapter wrappers and the webhook hook. Flushed once at the end of the
  // request by serverTimingMiddleware, which decides — based on the
  // SERVER_TIMING env — whether to emit them to the client, log them, or drop
  // them. See helpers/server-timing.ts.
  serverTiming?: { name: string; dur: number }[];
  // Set by `attemptUpstreamPasswordFallback` around its `users.create` call so
  // the signup gates (preUserSignupHook / validateSignupEmail) treat the
  // creation as a migration import rather than a fresh signup. Without this,
  // a connection that has both `disable_signup: true` and `import_mode: true`
  // would let users through the identifier step (correctly) only to be
  // rejected at user-creation time.
  is_lazy_migration?: boolean;
  // Set by custom token exchange around its `users.create` call. A
  // server-side creation is not a public signup, so the connection's
  // `disable_signup` setting doesn't apply (Auth0 parity); the
  // validate-registration and pre-registration hooks still run.
  is_server_side_user_creation?: boolean;
  // Set by the auth middleware when `client_id` was copied from a bearer
  // token's `azp`. Such a client_id is attribution only, never an auth-flow
  // signup, so user creation skips the signup gates.
  client_id_from_token?: boolean;
  // Set when this /authorize request established a session by redeeming a
  // session_transfer_token. Surfaced to post-login hooks as
  // `event.session_transfer_token`; `request` describes the request that
  // minted the token, not this one.
  session_transfer_token?: {
    client_id: string;
    scope?: string;
    request: { ip: string; asn?: string; user_agent?: string };
  };
  // Set when the session this /authorize request logs in with was created from
  // a session_transfer_token, on this request or an earlier one. Surfaced to
  // post-login hooks as `event.session.session_transfer`.
  session_transfer?: SessionTransferProvenance;
};
