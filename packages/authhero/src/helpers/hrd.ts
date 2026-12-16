import { Strategy, type Connection } from "@authhero/adapter-interfaces";
import { BUILTIN_STRATEGIES, type StrategyHandler } from "../strategies";

/**
 * The email domains that home realm discovery routes to a connection. A Google
 * Workspace connection is tied to its domains, so those count too.
 */
export function getHrdDomains(
  connection: Pick<Connection, "strategy" | "options">,
): string[] {
  const { options } = connection;
  return [
    ...(options?.domain_aliases ?? []),
    ...(connection.strategy === Strategy.GOOGLE_APPS
      ? [options?.domain, options?.tenant_domain]
      : []),
  ]
    .map((domain) => domain?.trim().toLowerCase())
    .filter((domain): domain is string => !!domain);
}

/**
 * Whether the connection leaves this email to the normal login steps
 * (`options.hrd_skip_plus_addresses`). Asked about the connection that
 * {@link findHrdConnection} found, so the exception can only take a route away:
 * a domain of several connections stays ambiguous. The caller has to rule out
 * domains with an enforced sign-in first.
 */
export function skipsHrdForPlusAddress(
  connection: Pick<Connection, "options">,
  email: string,
): boolean {
  return (
    connection.options?.hrd_skip_plus_addresses === true &&
    email.slice(0, Math.max(email.lastIndexOf("@"), 0)).includes("+")
  );
}

export function findHrdConnection(
  email: string,
  connections: readonly Connection[],
  envStrategies?: Record<string, StrategyHandler>,
): Connection | undefined {
  const at = email.lastIndexOf("@");
  if (at < 0) return undefined;
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase();
  if (!domain) return undefined;

  const matches = connections.filter((c) => {
    // Only route HRD to strategies that have a registered redirect handler.
    // This excludes Username-Password, email and sms.
    const isRegistered =
      c.strategy in BUILTIN_STRATEGIES ||
      (envStrategies !== undefined && c.strategy in envStrategies);
    if (!isRegistered) return false;
    return getHrdDomains(c).includes(domain);
  });

  // If multiple connections claim the same domain, treat as ambiguous and
  // skip HRD rather than silently routing to whichever happened to be first.
  return matches.length === 1 ? matches[0] : undefined;
}
