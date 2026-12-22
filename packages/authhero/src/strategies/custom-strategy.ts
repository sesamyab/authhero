import {
  DATABASE_CONNECTION_STRATEGY,
  Strategy,
} from "@authhero/adapter-interfaces";

/**
 * Strategies AuthHero itself gives a meaning to, lowercased. Wider than
 * `BUILTIN_STRATEGIES`: email, sms, database and `adfs` connections have no
 * redirect handler, but their user ids belong to login identities.
 */
const RESERVED_STRATEGIES: ReadonlySet<string> = new Set(
  [
    ...Object.values(Strategy),
    DATABASE_CONNECTION_STRATEGY,
    // Legacy spelling of database connections.
    "auth2",
  ].map((name) => name.toLowerCase()),
);

/**
 * True when `strategy` is a custom one that nobody can log in with: neither
 * reserved by AuthHero nor registered through `env.STRATEGIES`. Users of such
 * a connection only come from server-side flows: Custom Token Exchange,
 * `api.users.ensure` and the Management API.
 *
 * Names are compared ignoring case, so `SMS` or `Vipps` never pass as custom.
 * A `|` is refused because the strategy is the prefix of the user ids:
 * `oidc|acme` would give ids that a login on the `acme` connection also uses.
 */
export function isCustomNonLoginStrategy(
  strategy: string,
  envStrategies: Readonly<Record<string, unknown>> = {},
): boolean {
  const name = strategy.toLowerCase();
  return (
    name.trim() !== "" &&
    !name.includes("|") &&
    !RESERVED_STRATEGIES.has(name) &&
    !Object.keys(envStrategies).some((key) => key.toLowerCase() === name)
  );
}
