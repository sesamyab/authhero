import { Bindings } from "../types";
import { getTryConnectionClientId } from "../constants";
import { getIssuer } from "../variables";
import { LOGIN_BASE_PATHS, LOGIN_PATH_SEGMENT } from "../login-path";

export function getTryConnectionResultPath(): string {
  return `${LOGIN_PATH_SEGMENT}/try-connection-result`;
}

/**
 * Every path the result page is accepted on as a `redirect_uri`, including the
 * deprecated base path that clients and links created earlier still use.
 */
export function getTryConnectionResultPaths(): string[] {
  return LOGIN_BASE_PATHS.map(
    (basePath) => `${basePath.slice(1)}/try-connection-result`,
  );
}

// The result page is served by the login routes mounted at the issuer root,
// so the URL is built directly from the issuer to match.
export function getTryConnectionResultUrl(
  env: Bindings,
  customDomain?: string,
): string {
  return `${getIssuer(env, customDomain)}${getTryConnectionResultPath()}`;
}

/**
 * Idempotently ensure the per-tenant "Try Connection" client exists.
 *
 * The client has no explicit connection enablement — `getEnrichedClient`'s
 * fallback then exposes every tenant connection on it, so the same client
 * can drive a test for any connection without re-provisioning.
 *
 * Its only registered callback is the universal-login result page; the
 * /authorize handler additionally allows the issuer + universal-login
 * wildcards which already cover that URL.
 */
export async function ensureTryConnectionClient(
  env: Bindings,
  tenantId: string,
): Promise<string> {
  const clientId = getTryConnectionClientId(tenantId);
  const existing = await env.data.clients.get(tenantId, clientId);
  if (existing) {
    return clientId;
  }

  const resultUrl = getTryConnectionResultUrl(env);
  try {
    await env.data.clients.create(tenantId, {
      client_id: clientId,
      name: "AuthHero Try Connection",
      callbacks: [resultUrl],
      allowed_logout_urls: [],
      web_origins: [],
      connections: [],
      client_metadata: {
        system_purpose: "try_connection",
      },
    });
  } catch (err) {
    // Concurrent /try requests can both observe a missing client and race to
    // create it. If the row now exists, treat as success; otherwise rethrow.
    const concurrent = await env.data.clients.get(tenantId, clientId);
    if (!concurrent) {
      throw err;
    }
  }
  return clientId;
}
