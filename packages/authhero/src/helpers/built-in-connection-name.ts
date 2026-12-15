import {
  ConnectionsAdapter,
  Strategy,
  isDatabaseConnectionStrategy,
} from "@authhero/adapter-interfaces";
import { listAllTenantConnections } from "./database-connection-scope";

/**
 * True when `name` is a built-in connection name and the tenant has a stored
 * connection of that type, whatever that connection is called.
 *
 * AuthHero writes these names itself: passwordless logins store `email` or
 * `sms`, and the admin sends `Username-Password-Authentication` for any
 * database connection. They stand for the tenant's connection of the type, so
 * they only name a connection that doesn't exist when the tenant has none.
 */
export async function isStoredBuiltInConnection(
  connections: Pick<ConnectionsAdapter, "list">,
  tenant_id: string,
  name: string,
): Promise<boolean> {
  if (
    name !== Strategy.USERNAME_PASSWORD &&
    name !== Strategy.EMAIL &&
    name !== Strategy.SMS
  ) {
    return false;
  }

  const all = await listAllTenantConnections(connections, tenant_id);
  return all.some(({ strategy }) =>
    name === Strategy.USERNAME_PASSWORD
      ? isDatabaseConnectionStrategy(strategy)
      : strategy === name,
  );
}
