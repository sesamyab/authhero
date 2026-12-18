import {
  DataAdapters,
  ScimExternalId,
  User,
} from "@authhero/adapter-interfaces";

/**
 * The computed user id is already taken by somebody else: another external
 * identity, or a user of another connection.
 */
export class IdentityConflictError extends Error {
  constructor(userId: string, message?: string) {
    super(
      message ??
        `The user id ${userId} belongs to another person in the directory or to another connection. Remove that user to let this one in.`,
    );
    this.name = "IdentityConflictError";
  }
}

/**
 * How long the claim of a user that is being created keeps other identities
 * with the same user id out. Create the claim with {@link rememberFederatedUser}
 * before the user.
 */
const PENDING_CLAIM_MS = 5 * 60 * 1000;

/** A claim recent enough that its user may still be being created. */
function isPendingClaim(claim: ScimExternalId): boolean {
  return Date.now() - Date.parse(claim.created_at) < PENDING_CLAIM_MS;
}

export interface FederatedIdentity {
  tenant_id: string;
  connection: { id: string; name: string };
  /** The stable id the identity provider has for the user. */
  external_id: string;
  /** The user id a new user with this identity gets. */
  user_id: string;
}

/**
 * What {@link findFederatedUser} reads about an identity whose external id
 * has no mapping, when the caller has read it already (directory sync reads
 * a whole page in a few queries).
 */
export interface UnmappedIdentityReads {
  /** The user with the computed user id, of any connection. */
  user: User | null;
  /** The mapping of the computed user id. */
  claimed: ScimExternalId | null;
}

/**
 * The AuthHero user of an external identity whose computed user id can change
 * (it is built from the email by default, and emails get renamed and reused):
 *
 * 1. the user the external id is mapped to;
 * 2. the user with the computed id, unless that one is mapped to another
 *    external id. This adopts users from before the mapping, e.g. migrated
 *    ones.
 *
 * Null when the identity has no user yet. Throws {@link IdentityConflictError}
 * when a user would otherwise be handed to another person. Mappings of users
 * that no longer exist are removed on the way.
 */
export async function findFederatedUser(
  data: Pick<DataAdapters, "users" | "scimExternalIds">,
  identity: FederatedIdentity,
  /** Read by the caller, who knows that the external id has no mapping. */
  unmapped?: UnmappedIdentityReads,
): Promise<User | null> {
  const { tenant_id, connection, external_id, user_id } = identity;
  const { scimExternalIds } = data;

  const mapping = unmapped
    ? null
    : await scimExternalIds?.getByExternalId(
        tenant_id,
        connection.id,
        external_id,
      );
  if (mapping) {
    const mapped = await data.users.get(tenant_id, mapping.user_id);
    if (mapped?.connection === connection.name) return mapped;
    // The user was removed, and the id may since have gone to a user of
    // another connection, which the conflict check below then refuses. A
    // claim of this identity for the id it gets is kept: that is a creation
    // in progress, maybe by a concurrent sign-in or sync.
    if (mapped) {
      await scimExternalIds?.remove(tenant_id, connection.id, mapping.user_id);
    } else if (mapping.user_id !== user_id) {
      // A recent claim for another id is a creation in progress by an
      // operation that saw another email for the same person (a rename).
      // Removing it would let both create a user.
      if (isPendingClaim(mapping)) {
        throw new IdentityConflictError(
          mapping.user_id,
          "The user of this identity is being created. Try again shortly.",
        );
      }
      // Only removed while that user still doesn't exist.
      await scimExternalIds?.removeOrphaned(
        tenant_id,
        connection.id,
        mapping.user_id,
      );
    }
  }

  const user = unmapped
    ? unmapped.user
    : await data.users.get(tenant_id, user_id);
  const claimed = unmapped
    ? unmapped.claimed
    : await scimExternalIds?.getByUserId(tenant_id, connection.id, user_id);
  if (!user) {
    // A new user is claimed before it is created, so a recent claim of
    // another identity is a creation in progress. An old one is left by a
    // user that was removed, or by a creation that failed. This identity's
    // own claim is kept for the creation that comes next.
    if (claimed && claimed.external_id !== external_id) {
      if (isPendingClaim(claimed)) {
        throw new IdentityConflictError(user_id);
      }
      // Unless the other identity's user was created meanwhile.
      await scimExternalIds?.removeOrphaned(tenant_id, connection.id, user_id);
    }
    return null;
  }
  if (
    user.connection !== connection.name ||
    (claimed && claimed.external_id !== external_id)
  ) {
    throw new IdentityConflictError(user_id);
  }
  return user;
}

/**
 * Map the external id to the user, once. Resolves true when this call created
 * the mapping (with `status`), false when it was there already.
 */
export async function rememberFederatedUser(
  data: Pick<DataAdapters, "scimExternalIds">,
  identity: Omit<FederatedIdentity, "user_id">,
  user_id: string,
  status?: ScimExternalId["status"],
  options: {
    /**
     * The caller has just read that the external id has no mapping, so it is
     * created without reading that again. A mapping that a concurrent
     * operation created meanwhile still makes the creation fail, and is then
     * read.
     */
    unmapped?: boolean;
  } = {},
): Promise<boolean> {
  const { scimExternalIds } = data;
  if (!scimExternalIds) return false;
  const { tenant_id, connection, external_id } = identity;
  const mapped = async () =>
    (
      await scimExternalIds.getByExternalId(
        tenant_id,
        connection.id,
        external_id,
      )
    )?.user_id === user_id;
  if (!options.unmapped && (await mapped())) return false;
  try {
    await scimExternalIds.create(tenant_id, {
      connection_id: connection.id,
      external_id,
      user_id,
      ...(status ? { status } : {}),
    });
    return true;
  } catch (err) {
    // A sign-in and a sync can do this at the same time.
    if (!(await mapped())) throw err;
    return false;
  }
}
