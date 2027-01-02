import { AuthParams } from "@authhero/adapter-interfaces";

/**
 * Where to send the browser when a login can't go on: back to the app with an
 * error, as RFC 6749 section 4.1.2.1 describes. `undefined` when the login has
 * no redirect_uri.
 */
export function closedLoginUrl(authParams: AuthParams): string | undefined {
  if (!authParams.redirect_uri) return undefined;
  const url = new URL(authParams.redirect_uri);
  url.searchParams.set("error", "access_denied");
  url.searchParams.set("error_description", "Login session closed");
  // Include the state parameter if it was present in the original request.
  if (authParams.state) url.searchParams.set("state", authParams.state);
  return url.toString();
}
