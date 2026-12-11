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
  if (
    !data.directoryProvisionings ||
    !user.provider ||
    !DIRECTORY_STRATEGIES.has(user.provider)
  ) {
    return false;
  }
  const perPage = 100;
  for (let page = 0; ; page++) {
    const { connections } = await data.connections.list(tenantId, {
      page,
      per_page: perPage,
    });
    const connection = connections.find((it) => it.name === user.connection);
    if (connection?.id) {
      return !!(await data.directoryProvisionings.get(tenantId, connection.id));
    }
    if (connections.length < perPage) return false;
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
