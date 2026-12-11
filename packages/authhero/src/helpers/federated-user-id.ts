import { Connection, Strategy } from "@authhero/adapter-interfaces";
import { getProviderFromConnection } from "../strategies";
import { providerUserId } from "../utils/user-id";

/**
 * The part of a federated user's id after `{provider}|`. For SAML it contains
 * the connection name, as in Auth0. Other strategies use the identity
 * provider's value as is.
 */
export function buildFederatedSubject(
  connection: Connection,
  externalValue: string,
): string {
  return connection.strategy === Strategy.SAMLP
    ? `${connection.name}|${externalValue}`
    : externalValue;
}

/**
 * The `user_id` a login on `connection` gives the user the identity provider
 * identifies as `externalValue`:
 *
 * - `samlp`: `samlp|{connection name}|{value}`
 * - every other strategy: `{strategy}|{value}`
 *
 * The value is used as the identity provider sent it. Never normalize it
 * (trim, lowercase): login doesn't, and the two ids must be identical.
 */
export function buildFederatedUserId(
  connection: Connection,
  externalValue: string,
): string {
  return providerUserId(
    getProviderFromConnection(connection),
    buildFederatedSubject(connection, externalValue),
  );
}
