import { Bindings } from "../types";

/**
 * `/authorize/resume?state=…` on the host a login started on: the hop that
 * sends the browser back there so the session cookie lands on that host.
 *
 * `state` resumes an authenticated login session, so it never goes into a
 * plaintext Location. A stored http: authorization_url comes from a request
 * that reached the app over HTTP (e.g. a TLS-terminating proxy that dropped
 * the scheme), so the hop is upgraded to https:. Only a deployment whose
 * ISSUER is itself http: (local development) keeps http: hops.
 */
export function getResumeHopUrl(
  env: Bindings,
  authorizationUrl: URL,
  state: string,
): URL {
  const target = new URL("/authorize/resume", authorizationUrl.origin);
  if (
    target.protocol !== "https:" &&
    !env.ISSUER.toLowerCase().startsWith("http:")
  ) {
    target.protocol = "https:";
  }
  target.searchParams.set("state", state);
  return target;
}
