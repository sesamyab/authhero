export const Strategy = {
  EMAIL: "email",
  SMS: "sms",
  USERNAME_PASSWORD: "Username-Password-Authentication",
  GOOGLE_OAUTH2: "google-oauth2",
  /** Google Workspace enterprise connection, Auth0's name for it. */
  GOOGLE_APPS: "google-apps",
  APPLE: "apple",
  FACEBOOK: "facebook",
  GITHUB: "github",
  WINDOWSLIVE: "windowslive",
  VIPPS: "vipps",
  OIDC: "oidc",
  OAUTH2: "oauth2",
  SAMLP: "samlp",
  WAAD: "waad",
  ADFS: "adfs",
  OKTA: "okta",
  /**
   * Legacy AuthHero extension: a non-login connection that only namespaces
   * users created by actions (`api.users.ensure`), with ids `{name}|{id}`.
   * Never offered on login screens or `/authorize`. Use a custom strategy
   * instead; setting the strategy to the connection's name keeps the ids.
   */
  EXTERNAL: "external",
} as const;

export const StrategyType = {
  DATABASE: "database",
  SOCIAL: "social",
  PASSWORDLESS: "passwordless",
} as const;

/**
 * The strategy value Auth0 stores on database connections. The canonical
 * target for new connection rows; see isDatabaseConnectionStrategy for
 * the legacy spellings still present in existing data.
 */
export const DATABASE_CONNECTION_STRATEGY = "auth0";

/**
 * True when a connection's `strategy` field marks it as a native database
 * (username/password) connection.
 *
 * Auth0 stores database connections with `strategy: "auth0"`. Existing
 * AuthHero data also contains two legacy spellings: the connection NAME
 * ("Username-Password-Authentication") reused as the strategy, and the
 * legacy provider literal ("auth2"). All readers must accept all three
 * until connection rows are backfilled to "auth0".
 */
export function isDatabaseConnectionStrategy(
  strategy: string | undefined | null,
): boolean {
  return (
    strategy === DATABASE_CONNECTION_STRATEGY ||
    strategy === Strategy.USERNAME_PASSWORD ||
    strategy === "auth2"
  );
}
