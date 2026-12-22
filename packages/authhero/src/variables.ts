import {
  LOGIN_BASE_PATH,
  LOGIN_BASE_PATHS,
  LOGIN_PATH_SEGMENT,
} from "./login-path";
import { Bindings } from "./types";

export function getIssuer(env: Bindings, customDomain?: string) {
  if (customDomain) {
    return `https://${customDomain}/`;
  }
  return env.ISSUER;
}

export function getUniversalLoginUrl(
  env: Bindings,
  customDomain?: string,
  routePrefix: string = LOGIN_BASE_PATH,
) {
  // Accept "/u", "u/" etc. and normalize to a bare path segment.
  const prefix = routePrefix.replace(/^\/+|\/+$/g, "") || LOGIN_PATH_SEGMENT;
  if (customDomain) {
    return `https://${customDomain}/${prefix}/`;
  }
  if (env.UNIVERSAL_LOGIN_URL) {
    // Treat the configured value as a base and inject the route prefix so
    // callers passing a routePrefix (e.g. "u") target the right base instead
    // of the legacy path baked into UNIVERSAL_LOGIN_URL.
    const base = new URL(env.UNIVERSAL_LOGIN_URL);
    return `${base.origin}/${prefix}/`;
  }
  return `${env.ISSUER}${prefix}/`;
}

/**
 * Redirect targets on the auth server itself that every client may use
 * without registering them: the /u/info test screen, and the same screen at its
 * deprecated /u2/info address.
 *
 * These are exact URLs on purpose. A wildcard over the auth server's own host
 * would make every endpoint on it a valid `redirect_uri` for every client,
 * including the ones that redirect onward.
 */
export function getSelfCallbacks(env: Bindings, customDomain?: string) {
  return LOGIN_BASE_PATHS.map(
    (basePath) => `${getUniversalLoginUrl(env, customDomain, basePath)}info`,
  );
}

export function getAuthUrl(env: Bindings, customDomain?: string) {
  if (customDomain) {
    return `https://${customDomain}/`;
  }
  return env.OAUTH_API_URL || env.ISSUER;
}
