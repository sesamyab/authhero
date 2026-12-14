import {
  Connection,
  DataAdapters,
  Strategy,
  User,
} from "@authhero/adapter-interfaces";
import { compareUsersByAge } from "../users";

/** The strategies that support directory provisioning. */
const DIRECTORY_STRATEGIES: ReadonlySet<string> = new Set([
  Strategy.GOOGLE_APPS,
]);

export function supportsDirectoryProvisioning(
  connection: Pick<Connection, "strategy">,
): boolean {
  return DIRECTORY_STRATEGIES.has(connection.strategy);
}

export const SYNCED_USER_MUST_BE_PRIMARY =
  "A user that is provisioned by directory sync must be the primary account";

/**
 * Whether the user belongs to a connection with directory provisioning. Such
 * a user has to be the primary account when accounts are linked (as in
 * Auth0): a linked account's own profile, block and group memberships are not
 * used at sign-in, so the sync would have no effect on it.
 *
 * Costs nothing for users of other strategies.
 */
export async function isDirectoryProvisioned(
  data: Pick<DataAdapters, "connections" | "directoryProvisionings">,
  tenantId: string,
  user: { provider?: string; connection?: string },
): Promise<boolean> {
  return !!(await provisionedConnectionId(data, tenantId, user));
}

/** The id of the user's connection, when it has directory provisioning. */
async function provisionedConnectionId(
  data: Pick<DataAdapters, "connections" | "directoryProvisionings">,
  tenantId: string,
  user: { provider?: string; connection?: string },
): Promise<string | undefined> {
  if (
    !data.directoryProvisionings ||
    !user.provider ||
    !DIRECTORY_STRATEGIES.has(user.provider)
  ) {
    return undefined;
  }
  const perPage = 100;
  for (let page = 0; ; page++) {
    const { connections } = await data.connections.list(tenantId, {
      page,
      per_page: perPage,
    });
    const connection = connections.find((it) => it.name === user.connection);
    if (connection?.id) {
      const provisioning = await data.directoryProvisionings.get(
        tenantId,
        connection.id,
      );
      return provisioning ? connection.id : undefined;
    }
    if (connections.length < perPage) return undefined;
  }
}

/**
 * An administrator blocks the user: the block is theirs from now on, also
 * when the sync had blocked the user before, so the sync no longer lifts it.
 */
export async function takeOverSyncBlock(
  data: Pick<
    DataAdapters,
    "connections" | "directoryProvisionings" | "scimExternalIds"
  >,
  tenantId: string,
  user: { user_id: string; provider?: string; connection?: string },
): Promise<void> {
  const { scimExternalIds } = data;
  if (!scimExternalIds?.setStatus) return;
  const connectionId = await provisionedConnectionId(data, tenantId, user);
  if (!connectionId) return;
  const mapping = await scimExternalIds.getByUserId(
    tenantId,
    connectionId,
    user.user_id,
  );
  // `active`: the sync didn't block the user, and leaves the block alone.
  if (mapping?.status === "suspended" || mapping?.status === "deleted") {
    await scimExternalIds.setStatus(
      tenantId,
      connectionId,
      user.user_id,
      "active",
    );
  }
}

/** {@link isDirectoryProvisioned} for a user that is only known by its id. */
export async function isDirectoryProvisionedUserId(
  data: Pick<DataAdapters, "connections" | "directoryProvisionings" | "users">,
  tenantId: string,
  userId: string,
): Promise<boolean> {
  const provider = userId.slice(0, Math.max(userId.indexOf("|"), 0));
  if (!data.directoryProvisionings || !DIRECTORY_STRATEGIES.has(provider)) {
    return false;
  }
  const user = await data.users.get(tenantId, userId);
  return !!user && isDirectoryProvisioned(data, tenantId, user);
}

/**
 * Which of two accounts is the primary when they are linked automatically:
 * the one that directory sync provisions, otherwise the older one. Null when
 * both are provisioned, and can't be linked.
 */
export async function choosePrimary(
  data: Pick<DataAdapters, "connections" | "directoryProvisionings">,
  tenantId: string,
  a: User,
  b: User,
): Promise<{ primary: User; secondary: User } | null> {
  const [aSynced, bSynced] = [
    await isDirectoryProvisioned(data, tenantId, a),
    await isDirectoryProvisioned(data, tenantId, b),
  ];
  if (aSynced && bSynced) return null;
  const aFirst = aSynced || (!bSynced && compareUsersByAge(a, b) < 0);
  return aFirst ? { primary: a, secondary: b } : { primary: b, secondary: a };
}
