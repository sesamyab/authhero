import { Context } from "hono";
import {
  LoginSessionState,
  PRESERVE_LOCATION_HEADER,
} from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../types";
import { JSONHTTPException } from "../errors/json-http-exception";
import { getEnrichedClient } from "../helpers/client";
import { isCimdClientId } from "../helpers/cimd";
import { setTenantId } from "../helpers/set-tenant-id";
import { resolveLoginSessionTenant } from "../helpers/login-session-tenant";
import { createFrontChannelAuthResponse } from "./common";

// Matches the adapter-side truncation applied to authorization_url.
const AUTHORIZATION_URL_MAX_LENGTH = 1024;

function sharesRegistrableDomain(a: string, b: string): boolean {
  // Strip ports before comparing. This is a simple last-two-labels
  // heuristic (no Public Suffix List), used only as a fallback when the
  // target host is not a registered custom domain.
  const labelsA = a.split(":")[0]?.split(".") ?? [];
  const labelsB = b.split(":")[0]?.split(".") ?? [];
  if (labelsA.length < 2 || labelsB.length < 2) return false;
  const rootA = labelsA.slice(-2).join(".");
  const rootB = labelsB.slice(-2).join(".");
  return rootA === rootB;
}

async function isTrustedAuthorizationHost(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  targetHost: string,
  currentHost: string,
): Promise<boolean> {
  if (isDeploymentHost(ctx.env, targetHost)) return true;
  const domain = await ctx.env.data.customDomains.getByDomain(targetHost);
  if (domain) return true;
  return sharesRegistrableDomain(targetHost, currentHost);
}

/**
 * The deployment's own hosts: the ISSUER and OAUTH_API_URL hosts and the
 * tenant subdomains of the ISSUER host. A connection's callback can land on
 * the tenant's custom domain while the login started on one of these, and
 * the hop back has to reach it so the session cookie lands where it started.
 */
function isDeploymentHost(env: Bindings, targetHost: string): boolean {
  const target = targetHost.toLowerCase();
  const issuerHost = hostOf(env.ISSUER);
  if (target === issuerHost || target === hostOf(env.OAUTH_API_URL)) {
    return true;
  }
  if (!issuerHost || !target.endsWith(`.${issuerHost}`)) return false;
  const label = target.slice(0, -(issuerHost.length + 1));
  return label.length > 0 && !label.includes(".");
}

function allowsPlainHttp(env: Bindings): boolean {
  return env.ISSUER.toLowerCase().startsWith("http:");
}

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * Handler for `GET /authorize/resume?state=<login_session_id>`.
 *
 * Auth0 exposes an identically-named endpoint (see
 * `app.pocketlaw.com.har`): after a Universal Login sub-flow submits the
 * user's credentials, the sub-flow 302s here rather than issuing tokens
 * inline. This endpoint is the single terminal site that:
 *
 *  1. Hops to the original authorization host if the browser is on the
 *     wrong custom domain (so the session cookie lands under the right
 *     wildcard).
 *  2. Dispatches based on the LoginSessionMachine state.
 *  3. Delegates the actual token/code issuance (and cookie write) to
 *     `createFrontChannelAuthResponse`, which already handles MFA /
 *     passkey-nudge / response-mode branching.
 */
export async function resumeLoginSession(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  state: string,
): Promise<Response> {
  // loginSessions.get() currently ignores tenant_id, so we can look up by
  // the state (login_session_id) before we know the tenant.
  const loginSession = await ctx.env.data.loginSessions.get(
    ctx.var.tenant_id || "",
    state,
  );
  if (!loginSession) {
    throw new JSONHTTPException(403, { message: "State not found" });
  }

  // A session of another tenant than the request resolved is an unknown
  // state here, before the cross-domain hop too (some adapters load the
  // session by id alone). Without a request tenant the login session row
  // decides: a CIMD client_id (https URL) has a stub row in every tenant
  // that uses it, so a lookup by client_id alone can't identify the tenant
  // (#1731).
  const sessionTenant = resolveLoginSessionTenant(
    ctx.var.tenant_id,
    loginSession,
  );
  if (!sessionTenant.ok) {
    throw new JSONHTTPException(403, { message: "State not found" });
  }

  // Cross-domain hop. If /authorize was originally served from a different
  // custom domain than where the browser landed on /authorize/resume, send
  // it back to the original host before we set any cookie. This is the
  // role that connection.ts used to play with a 307 to /callback.
  //
  // The target host is treated as untrusted input: validate length, parse,
  // and confirm it is either a registered custom domain or shares the
  // registrable domain of the current host. Anything else falls through
  // and is served on the current host (no redirect).
  const rawAuthUrl = loginSession.authorization_url;
  if (rawAuthUrl && rawAuthUrl.length <= AUTHORIZATION_URL_MAX_LENGTH) {
    let authzUrl: URL | null = null;
    try {
      authzUrl = new URL(rawAuthUrl);
    } catch {
      authzUrl = null;
    }
    const currentHost = ctx.var.host || "";
    if (authzUrl && authzUrl.host && authzUrl.host !== currentHost) {
      const trusted = await isTrustedAuthorizationHost(
        ctx,
        authzUrl.host,
        currentHost,
      );
      if (trusted) {
        const target = new URL("/authorize/resume", authzUrl.origin);
        // `state` resumes an authenticated login session: never put it in a
        // plaintext Location. A stored http: URL comes from a request that
        // reached the app over HTTP (e.g. a TLS-terminating proxy that drops
        // the scheme), so upgrade it. Only a deployment whose ISSUER is
        // itself http: (local development) keeps http: hops.
        if (target.protocol !== "https:" && !allowsPlainHttp(ctx.env)) {
          target.protocol = "https:";
        }
        target.searchParams.set("state", state);
        return new Response(null, {
          status: 302,
          headers: {
            location: target.toString(),
            // Tell Location-rewriting proxies to leave this redirect alone:
            // the whole point of the hop is to reach the original
            // authorization host, so rewriting it back onto the request
            // host would loop forever.
            [PRESERVE_LOCATION_HEADER]: "1",
          },
        });
      }
    }
  }

  // Resolve the tenant and stamp (tenant_id, client_id) on the context
  // BEFORE fetching the enriched client: the client-bundle wrapper routes
  // reads by ctx.var, so without this every resume pays per-entity
  // round-trips for tenant/connections/clientConnections instead of one
  // bundle cache hit. Only an adapter that doesn't return the session's
  // tenant falls back, for a registered client, to the global client lookup.
  const sessionClientId = loginSession.authParams.client_id;
  let resolvedTenantId = sessionTenant.tenantId;
  if (!resolvedTenantId && !isCimdClientId(sessionClientId)) {
    const clientWithTenant =
      await ctx.env.data.clients.getByClientId(sessionClientId);
    if (!clientWithTenant) {
      throw new JSONHTTPException(403, { message: "Client not found" });
    }
    resolvedTenantId = clientWithTenant.tenant_id;
  }
  if (resolvedTenantId) {
    setTenantId(ctx, resolvedTenantId);
    ctx.set("client_id", sessionClientId);
  }

  const client = await getEnrichedClient(
    ctx.env,
    sessionClientId,
    resolvedTenantId,
  );
  setTenantId(ctx, client.tenant.id);
  ctx.set("client_id", client.client_id);

  const currentState = loginSession.state || LoginSessionState.PENDING;

  if (currentState === LoginSessionState.PENDING) {
    // Someone hit /authorize/resume without completing a sub-flow first.
    throw new JSONHTTPException(400, {
      error: "invalid_request",
      error_description: "Login session is not yet authenticated",
    });
  }

  if (currentState === LoginSessionState.COMPLETED) {
    // Replay: the session already issued its tokens.
    throw new JSONHTTPException(409, {
      error: "invalid_request",
      error_description: "Login session has already been completed",
    });
  }

  if (currentState === LoginSessionState.FAILED) {
    throw new JSONHTTPException(400, {
      error: "access_denied",
      error_description: `Login session failed: ${loginSession.failure_reason || "unknown reason"}`,
    });
  }

  if (currentState === LoginSessionState.EXPIRED) {
    throw new JSONHTTPException(400, {
      error: "invalid_request",
      error_description: "Login session has expired",
    });
  }

  // AUTHENTICATED or AWAITING_* — rehydrate user and delegate.
  // createFrontChannelAuthResponse already detects AWAITING_MFA /
  // passkey-nudge / continuation states and redirects to the right UL
  // screen, so we don't need to duplicate that dispatch.
  if (!loginSession.user_id) {
    throw new JSONHTTPException(500, {
      message: "Authenticated login session has no user_id",
    });
  }

  const user = await ctx.env.data.users.get(
    client.tenant.id,
    loginSession.user_id,
  );
  if (!user) {
    throw new JSONHTTPException(500, {
      message: "Authenticated user not found",
    });
  }

  ctx.set("user_id", user.user_id);
  if (loginSession.auth_connection) {
    ctx.set("connection", loginSession.auth_connection);
  }

  return createFrontChannelAuthResponse(ctx, {
    authParams: loginSession.authParams,
    client,
    user,
    loginSession,
    authStrategy: loginSession.auth_strategy,
    authConnection: loginSession.auth_connection,
  });
}
