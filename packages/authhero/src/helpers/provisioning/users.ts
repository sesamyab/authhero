import {
  User,
  UserInsert,
  isUniqueViolation,
} from "@authhero/adapter-interfaces";
import { prepareUserDeletion } from "../../hooks/user-deletion";
import {
  revokeAccountSessions,
  revokeUserSessions,
} from "../revoke-user-sessions";
import { getAllUsersByEmail } from "../users";
import { ScimError } from "../scim/responses";
import { ProvisioningContext, ProvisioningCtx } from "./context";

/**
 * Writes to the users of a connection on behalf of its identity provider.
 * Used by every way users can be provisioned, so they behave the same
 * whichever of them created the user.
 */

export async function upsertExternalId(
  s: ProvisioningContext,
  user_id: string,
  externalId: string | undefined,
): Promise<void> {
  if (!externalId) return;
  const existing = await s.data.scimExternalIds.getByUserId(
    s.tenant_id,
    s.connection_id,
    user_id,
  );
  if (existing && existing.external_id === externalId) return;

  // externalId is unique per connection, so a value already claimed by another
  // user is a SCIM uniqueness conflict, not a 500 out of the unique index.
  const claimed = await s.data.scimExternalIds.getByExternalId(
    s.tenant_id,
    s.connection_id,
    externalId,
  );
  if (claimed && claimed.user_id !== user_id) {
    if (await s.data.users.get(s.tenant_id, claimed.user_id)) {
      throw new ScimError(
        409,
        "A user with this externalId already exists",
        "uniqueness",
      );
    }
    // Left behind by a user that was deleted outside SCIM. Without this, the
    // identity provider could never provision that person again. If the user
    // was provisioned again since the check above, nothing is removed and the
    // unique index answers the conflict below.
    await s.data.scimExternalIds.removeOrphaned(
      s.tenant_id,
      s.connection_id,
      claimed.user_id,
    );
  }

  if (existing) {
    // externalId is immutable in practice; replace by remove+create.
    await s.data.scimExternalIds.remove(s.tenant_id, s.connection_id, user_id);
  }
  try {
    await s.data.scimExternalIds.create(s.tenant_id, {
      connection_id: s.connection_id,
      external_id: externalId,
      user_id,
    });
  } catch (err) {
    // Put the previous mapping back so the user doesn't end up with no
    // externalId at all, then report a lost race on the unique index as a
    // conflict.
    if (existing) {
      await s.data.scimExternalIds
        .create(s.tenant_id, {
          connection_id: s.connection_id,
          external_id: existing.external_id,
          user_id,
        })
        .catch(() => undefined);
    }
    if (!isUniqueViolation(err)) throw err;
    throw new ScimError(
      409,
      "A user with this externalId already exists",
      "uniqueness",
    );
  }
}

/** Create a user of the connection and map the identity provider's id to it. */
export async function createProvisionedUser(
  s: ProvisioningContext,
  fields: Omit<
    UserInsert,
    "provider" | "connection" | "is_social" | "email_verified"
  >,
  externalId: string | undefined,
): Promise<User> {
  const user = await s.data.users.create(s.tenant_id, {
    ...fields,
    blocked: fields.blocked ?? false,
    email_verified: true,
    is_social: false,
    provider: s.connection.strategy,
    connection: s.connection.name,
  });
  await upsertExternalId(s, user.user_id, externalId);
  return user;
}

/** Update a provisioned user; a user who becomes blocked loses all sessions. */
export async function updateProvisionedUser(
  ctx: ProvisioningCtx,
  s: ProvisioningContext,
  user: User,
  fields: Partial<User>,
  externalId: string | undefined,
): Promise<void> {
  const willBlock = fields.blocked === true && !user.blocked;
  await assertEmailIsFree(s, user, fields.email);
  await s.data.users.update(s.tenant_id, user.user_id, fields);
  await upsertExternalId(s, user.user_id, externalId);
  if (willBlock) await revokeUserSessions(ctx, s.tenant_id, user.user_id);
}

/**
 * An address is unique per provider. Checked before the write, so a taken one
 * is a uniqueness conflict and not a database error.
 */
async function assertEmailIsFree(
  s: ProvisioningContext,
  user: User,
  email: string | null | undefined,
): Promise<void> {
  if (!email || email.toLowerCase() === user.email?.toLowerCase()) return;
  const holders = await getAllUsersByEmail(
    s.data.users,
    s.tenant_id,
    email.toLowerCase(),
  );
  if (
    holders.some(
      (it) => it.provider === user.provider && it.user_id !== user.user_id,
    )
  ) {
    throw new ScimError(
      409,
      "A user with this email already exists",
      "uniqueness",
    );
  }
}

/**
 * Delete a provisioned user and everything that gives them access.
 * Deprovisioning must end the user's access immediately, exactly as
 * deactivation does: removing the row alone would leave live sessions and
 * refresh tokens behind.
 */
export async function deleteProvisionedUser(
  ctx: ProvisioningCtx,
  s: ProvisioningContext,
  user_id: string,
): Promise<void> {
  // Approve first, then clean up while the row still exists. A cleanup
  // failure remains retryable: the next delete can still find this user.
  const commitDeletion = await prepareUserDeletion(
    ctx,
    s.data,
    s.tenant_id,
    user_id,
  );
  if (!commitDeletion) throw new ScimError(404, "User not found");
  const endedUserIds = await revokeAccountSessions(ctx, s.tenant_id, user_id);
  // Removes the mapping to the external id as well, in the same transaction.
  await commitDeletion(endedUserIds);
}
