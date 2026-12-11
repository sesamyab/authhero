import { Connection, Strategy } from "@authhero/adapter-interfaces";
import { getProviderFromConnection } from "../strategies";
import { providerUserId } from "../utils/user-id";

/**
 * Strategies whose user ids include the connection name, as in Auth0
 * (`oidc|{connection}|{sub}`, `samlp|{connection}|{nameid}`, ...). A subject
 * from these identity providers is only unique within the identity provider
 * that issued it, and several connections can share the strategy.
 */
const CONNECTION_IN_USER_ID = new Set<string>([
  Strategy.SAMLP,
  Strategy.OIDC,
  Strategy.OKTA,
  Strategy.OAUTH2,
]);

/** True when user ids of `strategy` include the connection name. */
export function userIdIncludesConnection(strategy: string): boolean {
  return CONNECTION_IN_USER_ID.has(strategy);
}

/**
 * True when a login on a connection of `strategy` only matches users of that
 * connection. Besides the strategies whose ids include the connection, this
 * covers `waad`: its ids stay `waad|{sub}`, but several connections can sign
 * users in from different Microsoft Entra ID directories.
 */
export function matchesWithinConnection(strategy: string): boolean {
  return userIdIncludesConnection(strategy) || strategy === Strategy.WAAD;
}

/**
 * The part of a federated user's id after `{provider}|`. For `samlp`, `oidc`,
 * `okta` and `oauth2` connections that is `{connection name}|{value}`, as in
 * Auth0. Other strategies use the identity provider's value as is.
 */
export function buildFederatedSubject(
  connection: Pick<Connection, "name" | "strategy">,
  externalValue: string,
): string {
  return userIdIncludesConnection(connection.strategy)
    ? `${connection.name}|${externalValue}`
    : externalValue;
}

/**
 * The `user_id` a login on `connection` gives the user the identity provider
 * identifies as `externalValue`:
 *
 * - `samlp`, `oidc`, `okta`, `oauth2`: `{strategy}|{connection name}|{value}`
 * - every other strategy: `{strategy}|{value}`
 *
 * The value is used as the identity provider sent it. Never normalize it
 * (trim, lowercase): login doesn't, and the two ids must be identical.
 */
export function buildFederatedUserId(
  connection: Pick<Connection, "name" | "strategy">,
  externalValue: string,
): string {
  return providerUserId(
    getProviderFromConnection(connection),
    buildFederatedSubject(connection, externalValue),
  );
}
