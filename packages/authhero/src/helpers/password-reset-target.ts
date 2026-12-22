import {
  isDatabaseConnectionStrategy,
  Strategy,
  User,
} from "@authhero/adapter-interfaces";
import { HTTPException } from "hono/http-exception";
import type { Bindings } from "../types";
import { getUsernamePasswordUser } from "../utils/username-password-provider";
import type { EnrichedClient } from "./client";
import {
  hasNoSelfServiceDatabaseConnection,
  isUserInNonInteractiveConnection,
  listAllTenantConnections,
  resolveClientDatabaseConnection,
} from "./database-connection-scope";

/**
 * The identifier and connection a password reset through `client` must use to
 * change the password of exactly `user`.
 *
 * A reset looks its account up by identifier and connection, so this runs the
 * same lookup and returns `undefined` unless it finds this very user. That is
 * the case for a user without a password identity (also when one is linked to
 * them), a connection the client doesn't offer, or a non-interactive one.
 */
export async function resolvePasswordResetTarget(
  env: Bindings,
  client: EnrichedClient,
  user: User,
): Promise<{ username: string; connection?: string } | undefined> {
  const username = user.email || user.username;
  if (!username) return undefined;

  const { connections } = env.data;
  const tenantId = client.tenant.id;

  // Legacy rows can carry a name no connection has; those belong to the
  // client's database connection, as they do at login.
  const named = (await listAllTenantConnections(connections, tenantId)).some(
    (connection) =>
      connection.name === user.connection &&
      isDatabaseConnectionStrategy(connection.strategy),
  );

  let connection;
  try {
    connection = resolveClientDatabaseConnection(
      client,
      named ? user.connection : undefined,
    );
  } catch (error) {
    // The client doesn't offer the user's connection.
    if (error instanceof HTTPException) return undefined;
    throw error;
  }

  if (
    (await hasNoSelfServiceDatabaseConnection(
      connections,
      client,
      connection,
    )) ||
    (await isUserInNonInteractiveConnection(
      connections,
      tenantId,
      user,
      connection,
    ))
  ) {
    return undefined;
  }

  const match = await getUsernamePasswordUser({
    env,
    tenant_id: tenantId,
    username,
    connection: connection?.name ?? Strategy.USERNAME_PASSWORD,
  });
  if (match?.user_id !== user.user_id) return undefined;

  return { username, connection: connection?.name };
}
