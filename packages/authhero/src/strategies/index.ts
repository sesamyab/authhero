import { Context } from "hono";
import { Connection, Strategy } from "@authhero/adapter-interfaces";
import * as apple from "./apple";
import * as facebook from "./facebook";
import * as google from "./google-oauth2";
import * as googleApps from "./google-apps";
import * as vipps from "./vipps";
import * as github from "./github";
import * as windowslive from "./windowslive";
import * as waad from "./waad";
import * as oidc from "./oidc";
import * as oauth2 from "./oauth2";
import * as samlp from "./samlp";
import { Bindings, Variables } from "../types";
import { getAuthUrl } from "../variables";
import { getTenantPlatformHost } from "../helpers/tenant-base-url";

/**
 * The redirect_uri strategies hand to the upstream IdP.
 *
 * Inside a login this is the URL `resolveConnectionCallbackUrl` settled on
 * when the login started (stored with its state, so the callback redeems the
 * code with the very same URL). Otherwise it is `options.callback_url`, else
 * `/login/callback` on the request's host.
 */
export function getConnectionCallbackUrl(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  connection: Connection,
): string {
  return (
    ctx.var.connection_callback_url ??
    connection.options?.callback_url ??
    `${getAuthUrl(ctx.env, ctx.var.custom_domain)}login/callback`
  );
}

/**
 * Settle the redirect_uri for a connection login that starts in this request
 * and make `getConnectionCallbackUrl` return it.
 *
 * `options.callback_url` pins it. Without one it is `/login/callback` on a
 * **stable** host, one that never changes by itself, since every IdP has it
 * registered:
 *
 * 1. the tenant's own host the request came in on (one of its custom
 *    domains, or its subdomain);
 * 2. else `{tenant}.{issuer-host}` when `tenantSubdomains` is on
 *    (`getTenantPlatformHost`);
 * 3. else the shared host.
 *
 * Unlike the links of `getTenantBaseUrl`, a callback never moves to the
 * tenant's (new or primary) custom domain on its own: adding a custom domain
 * or changing the primary one doesn't change it. `/login/callback` resolves
 * the tenant from the state, so it never needs `tenant_id`.
 *
 * `stayOnRequestHost`: the login can't be sent back to the host it started
 * on after the callback (its login session has no `authorization_url` for
 * /authorize/resume to hop to, e.g. a direct `/authorize?connection=`). The
 * session cookie is written on the callback's host, so the callback then
 * stays on the request's host, where the login and later `prompt=none`
 * requests run.
 */
export async function resolveConnectionCallbackUrl(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  connection: Connection,
  tenantId: string,
  options: { stayOnRequestHost?: boolean } = {},
): Promise<string> {
  const callbackUrl =
    connection.options?.callback_url ??
    `${getStableCallbackBase(ctx, tenantId, options.stayOnRequestHost)}login/callback`;
  ctx.set("connection_callback_url", callbackUrl);
  return callbackUrl;
}

function getStableCallbackBase(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  tenantId: string,
  stayOnRequestHost: boolean | undefined,
): string {
  if (stayOnRequestHost) return getAuthUrl(ctx.env, ctx.var.custom_domain);
  if (ctx.var.tenant_id === tenantId && ctx.var.custom_domain) {
    return getAuthUrl(ctx.env, ctx.var.custom_domain);
  }
  const platformHost = getTenantPlatformHost(ctx, tenantId)?.host;
  return getAuthUrl(ctx.env, platformHost);
}

/**
 * At a connection callback: redeem with the redirect_uri the login was
 * started with. States stored before the URL was recorded fall back to
 * `getConnectionCallbackUrl`'s request-host default, which is what those
 * logins were started with.
 */
export function useStoredConnectionCallbackUrl(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  storedCallbackUrl: string | undefined,
): void {
  if (storedCallbackUrl) ctx.set("connection_callback_url", storedCallbackUrl);
}

export type UserInfo = {
  sub: string;
  email?: string;
  /** As the identity provider sent it: a boolean, or text. */
  email_verified?: unknown;
  given_name?: string;
  family_name?: string;
  name?: string;
  /**
   * The identity provider's stable id of the user, for strategies where `sub`
   * (the part of the user id) can change. The user is then found by this id
   * first. Not part of the profile.
   */
  external_id?: string;
};

/**
 * Verified result returned by strategies that also expose the unmodified
 * upstream payload (id_token payload, userinfo response, etc.). Used by the
 * "Try Connection" diagnostic flow to surface raw provider claims to the
 * caller — production flows only consume `userinfo`.
 */
export type UserInfoWithRaw = {
  userinfo: UserInfo;
  raw: Record<string, unknown> | null;
};

export type StrategyHandler = {
  displayName: string;
  logoDataUri: string;
  getRedirect: (
    ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
    connection: Connection,
    loginHint?: string,
  ) => Promise<{
    redirectUrl: string;
    code: string;
    codeVerifier?: string;
    // When set, the browser must POST these fields to `redirectUrl` (an
    // auto-submitting form) instead of following a redirect — the SAML
    // HTTP-POST binding.
    formPost?: Record<string, string>;
  }>;
  validateAuthorizationCodeAndGetUser: (
    ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
    connection: Connection,
    code: string,
    codeVerifier?: string,
  ) => Promise<UserInfo>;
  // Optional variant returning the raw upstream payload alongside the
  // normalized `UserInfo`. When unimplemented, the try-connection flow
  // falls back to `validateAuthorizationCodeAndGetUser` and surfaces
  // `raw: null` — strategies are expected to add this incrementally.
  validateAuthorizationCodeAndGetUserWithRaw?: (
    ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
    connection: Connection,
    code: string,
    codeVerifier?: string,
  ) => Promise<UserInfoWithRaw>;
  disableEmbeddedBrowsers?: boolean;
  // Consume the `oauth2_state` on the first callback. For strategies whose
  // callback carries a bearer credential (a SAMLResponse) rather than a
  // single-use upstream code.
  singleUseState?: boolean;
};

// Built-in strategies that can be displayed on the login page
export const BUILTIN_STRATEGIES: Record<string, StrategyHandler> = {
  [Strategy.APPLE]: apple,
  [Strategy.FACEBOOK]: facebook,
  [Strategy.GOOGLE_OAUTH2]: google,
  [Strategy.GOOGLE_APPS]: googleApps,
  [Strategy.VIPPS]: vipps,
  [Strategy.GITHUB]: github,
  [Strategy.WINDOWSLIVE]: windowslive,
  [Strategy.WAAD]: waad,
  [Strategy.OIDC]: oidc,
  [Strategy.OAUTH2]: oauth2,
  // Okta enterprise connections are OIDC under the hood; aliasing the OIDC
  // handler keeps the `okta|` user_id prefix.
  [Strategy.OKTA]: oidc,
  [Strategy.SAMLP]: samlp,
};

export function getStrategy(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  name: string,
): StrategyHandler {
  const envStrategies = ctx.env.STRATEGIES || {};

  const strategies: Record<string, StrategyHandler> = {
    ...BUILTIN_STRATEGIES,
    ...envStrategies,
  };

  const strategy = strategies[name];
  if (!strategy) {
    throw new Error(`Strategy ${name} not found`);
  }

  return strategy;
}

// Enterprise strategies (used for classifying the auth session, not for
// provider-prefix resolution — Auth0 prefixes user_ids with the strategy
// name regardless of social/enterprise; for samlp, oidc, okta and oauth2 the
// connection name is part of the id body, see helpers/federated-user-id.ts).
export const ENTERPRISE_STRATEGIES = new Set<string>([
  Strategy.OIDC,
  Strategy.SAMLP,
  Strategy.WAAD,
  Strategy.ADFS,
  Strategy.OAUTH2,
  Strategy.OKTA,
  Strategy.GOOGLE_APPS,
]);

/**
 * Built-in social strategies that send no `email_verified` and whose provider
 * doesn't document that every address is confirmed.
 */
const EMAIL_UNVERIFIED_WITHOUT_FLAG = new Set<string>([Strategy.WINDOWSLIVE]);

/**
 * Whether the address of a social login without `email_verified` counts as not
 * verified. Always for a strategy from `env.STRATEGIES`, which can send the
 * flag when its provider checks addresses.
 */
export function isEmailUnverifiedWithoutFlag(
  strategy: string,
  envStrategies: Readonly<Record<string, unknown>> = {},
): boolean {
  if (ENTERPRISE_STRATEGIES.has(strategy)) return false;
  return (
    EMAIL_UNVERIFIED_WITHOUT_FLAG.has(strategy) ||
    Object.hasOwn(envStrategies, strategy) ||
    !Object.hasOwn(BUILTIN_STRATEGIES, strategy)
  );
}

// Get provider name from a connection (Auth0 compatible).
// Auth0 always prefixes user_ids with the strategy name:
//   windowslive|<sub>, waad|<oid>, samlp|<conn>|<nameid>, oidc|<conn>|<sub>.
export function getProviderFromConnection(
  connection: Pick<Connection, "strategy">,
): string {
  return connection.strategy;
}

// Envelope icon for passwordless (email/SMS) connections
const PASSWORDLESS_ICON =
  "data:image/svg+xml,%3Csvg%20width%3D%2245%22%20height%3D%2245%22%20viewBox%3D%220%200%2045%2045%22%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E%3Crect%20x%3D%225%22%20y%3D%2210%22%20width%3D%2235%22%20height%3D%2225%22%20rx%3D%223%22%20fill%3D%22none%22%20stroke%3D%22%23666%22%20stroke-width%3D%222%22%2F%3E%3Cpath%20d%3D%22M5%2013l17.5%2012L40%2013%22%20fill%3D%22none%22%20stroke%3D%22%23666%22%20stroke-width%3D%222%22%20stroke-linejoin%3D%22round%22%2F%3E%3C%2Fsvg%3E";

/**
 * Get the icon URL for a connection, falling back to strategy defaults
 */
export function getConnectionIconUrl(connection: {
  strategy: string;
  options?: { icon_url?: string };
}): string | undefined {
  // First, check for custom icon_url in connection options
  if (connection.options?.icon_url) {
    return connection.options.icon_url;
  }
  // Passwordless strategies get an envelope icon
  if (
    connection.strategy === Strategy.EMAIL ||
    connection.strategy === Strategy.SMS
  ) {
    return PASSWORDLESS_ICON;
  }
  // Fall back to strategy's logoDataUri
  const strategy = BUILTIN_STRATEGIES[connection.strategy];
  return strategy?.logoDataUri;
}
