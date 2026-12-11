import { isTryConnectionClientId } from "../constants";

/**
 * Platform-managed clients with no business meaning to admins, such as the
 * per-tenant "AuthHero Try Connection" stub created by
 * ensureTryConnectionClient. The management API treats them as if they did
 * not exist.
 */
export function isSystemClient(
  client: {
    client_id?: string;
    client_metadata?: Record<string, string> | null;
  } | null,
): boolean {
  if (!client?.client_id) return false;
  if (client.client_metadata?.system_purpose === "try_connection") return true;
  return isTryConnectionClientId(client.client_id);
}
