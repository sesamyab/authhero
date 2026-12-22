/**
 * Base path of the universal login. Every URL AuthHero generates for a login
 * page, screen, form action or ticket link starts here.
 */
export const LOGIN_BASE_PATH = "/u";

/**
 * The former base path. Deprecated, to be removed in a future major version at
 * the earliest, but still served so that old links, tickets and flows in
 * progress keep working. Only use it to serve or accept requests, never to
 * generate a URL.
 */
export const LEGACY_LOGIN_BASE_PATH = "/u2";

/** Both base paths, for code that compares or allowlists request paths. */
export const LOGIN_BASE_PATHS = [
  LOGIN_BASE_PATH,
  LEGACY_LOGIN_BASE_PATH,
] as const;

/**
 * The path and query of a login page URL with the deprecated base path swapped
 * for the current one, for links a page builds back to itself.
 */
export function onLoginBasePath(requestUrl: string): string {
  const { pathname, search } = new URL(requestUrl, "http://localhost");
  return pathname.startsWith(`${LEGACY_LOGIN_BASE_PATH}/`)
    ? `${LOGIN_BASE_PATH}${pathname.slice(LEGACY_LOGIN_BASE_PATH.length)}${search}`
    : `${pathname}${search}`;
}

/** {@link LOGIN_BASE_PATH} without the leading slash, for URLs joined to a base. */
export const LOGIN_PATH_SEGMENT = LOGIN_BASE_PATH.slice(1);
