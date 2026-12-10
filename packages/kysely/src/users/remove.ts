import { Kysely } from "kysely";
import { WriteOptions } from "@authhero/adapter-interfaces";
import { Database, databaseOptions } from "../db";
import { insertOutboxEvent } from "../outbox/create";

export function remove(
  db: Kysely<Database>,
  databaseOptions: databaseOptions = { useTransactions: true },
) {
  return async (
    tenant_id: string,
    user_id: string,
    options?: WriteOptions,
  ): Promise<boolean> => {
    // Planetscale has no cascading delete as it has no FK
    // so we manually remove related rows before deleting users
    const execute = async (trx: Kysely<Database>): Promise<boolean> => {
      await trx
        .deleteFrom("authentication_methods")
        .where("authentication_methods.tenant_id", "=", tenant_id)
        .where("authentication_methods.user_id", "in", (qb) =>
          qb
            .selectFrom("users")
            .select("users.user_id")
            .where("users.tenant_id", "=", tenant_id)
            .where((eb) =>
              eb.or([
                eb("users.user_id", "=", user_id),
                eb("users.linked_to", "=", user_id),
              ]),
            ),
        )
        .execute();

      // Group memberships of the user and its linked identities, so a
      // deleted user is not listed as a member and a user later created with
      // the same id does not inherit them.
      await trx
        .deleteFrom("user_groups")
        .where("user_groups.tenant_id", "=", tenant_id)
        .where("user_groups.user_id", "in", (qb) =>
          qb
            .selectFrom("users")
            .select("users.user_id")
            .where("users.tenant_id", "=", tenant_id)
            .where((eb) =>
              eb.or([
                eb("users.user_id", "=", user_id),
                eb("users.linked_to", "=", user_id),
              ]),
            ),
        )
        .execute();

      await trx
        .deleteFrom("users")
        .where("users.tenant_id", "=", tenant_id)
        .where("users.linked_to", "=", user_id)
        .execute();

      const results = await trx
        .deleteFrom("users")
        .where("users.tenant_id", "=", tenant_id)
        .where("users.user_id", "=", user_id)
        .execute();

      // Companion outbox events (issue #1057): the post-deletion event commits
      // in the same transaction as the deletes, so a crash between them can
      // never drop the event while the user is gone (or vice versa).
      // Scope the outbox row to the operation's tenant, not `event.tenant_id`,
      // so a companion event can never drift into a different tenant than the
      // user delete it commits with.
      for (const event of options?.outboxEvents ?? []) {
        await insertOutboxEvent(trx, tenant_id, event.id, event);
      }

      return results.length === 1;
    };

    // One transaction for the whole cascade, so a failed delete leaves the
    // user, its linked identities, credentials and group memberships in place.
    // Join the caller's transaction when there is one.
    if (db.isTransaction) return execute(db);
    // Without transactions (D1), a transaction is only opened for companion
    // outbox events, as before.
    if (databaseOptions.useTransactions || options?.outboxEvents?.length) {
      return db.transaction().execute(execute);
    }
    return execute(db);
  };
}
