import { DeleteResult, ExpressionBuilder, Kysely } from "kysely";
import { WriteOptions } from "@authhero/adapter-interfaces";
import { Database, databaseOptions } from "../db";
import { insertOutboxEvent } from "../outbox/create";
import { ID_CHUNK } from "../helpers/id-chunk";
import { isMysql } from "../helpers/is-mysql";
import { retryLockConflicts } from "../helpers/retry-lock-conflicts";
import { inTransactionWhereSupported } from "../helpers/transaction-where-supported";

// Everything that is stored for a user by its id. Most databases that run
// this adapter have no foreign keys to cascade through (PlanetScale), and not
// every table has one to users, so all of them are listed. Left out on purpose:
// logs, and the references that say who made something
// (clients.owner_user_id, client_registration_tokens.created_by).
const USER_TABLES = [
  "refresh_tokens",
  "sessions",
  "login_sessions",
  "codes",
  "grants",
  "authentication_methods",
  "passwords",
  "user_groups",
  "user_organizations",
  "user_permissions",
  "user_roles",
  "scim_external_ids",
  "user_activity",
] as const;

const isUserOrLinked =
  (user_id: string) => (eb: ExpressionBuilder<Database, "users">) =>
    eb.or([
      eb("users.user_id", "=", user_id),
      eb("users.linked_to", "=", user_id),
    ]);

/**
 * Deletes the user and the accounts linked to it, in the order of `ids`, after
 * everything stored for them. In a transaction the accounts can't change
 * meanwhile. Without one, each statement checks that the account is still
 * linked: an account that was unlinked is kept.
 */
async function deleteAccounts(
  trx: Kysely<Database>,
  tenant_id: string,
  user_id: string,
  ids: string[],
): Promise<DeleteResult[]> {
  // Without a transaction, the deletes below have each id twice.
  const size = trx.isTransaction ? ID_CHUNK : ID_CHUNK / 2;
  // Only the first chunk can be smaller, so the last ids go together.
  const chunks: string[][] = [];
  for (let end = ids.length; end > 0; end -= size) {
    chunks.unshift(ids.slice(Math.max(0, end - size), end));
  }

  for (const chunk of chunks) {
    for (const table of USER_TABLES) {
      await trx
        .deleteFrom(table)
        .where("tenant_id", "=", tenant_id)
        .where("user_id", "in", chunk)
        .$if(!trx.isTransaction, (qb) =>
          qb.where("user_id", "in", (eb) =>
            eb
              .selectFrom("users")
              .select("users.user_id")
              .where("users.tenant_id", "=", tenant_id)
              .where("users.user_id", "in", chunk)
              .where(isUserOrLinked(user_id)),
          ),
        )
        .execute();
    }
  }
  let results: DeleteResult[] = [];
  for (const chunk of chunks) {
    results = await trx
      .deleteFrom("users")
      .where("users.tenant_id", "=", tenant_id)
      .where("users.user_id", "in", chunk)
      .where(isUserOrLinked(user_id))
      .execute();
  }
  return results;
}

export function remove(
  db: Kysely<Database>,
  databaseOptions: databaseOptions = { useTransactions: true },
) {
  return async (
    tenant_id: string,
    user_id: string,
    options?: WriteOptions,
  ): Promise<boolean> => {
    // Deletes the user, the accounts linked to it and everything stored for
    // them. The ids are read first, so that every delete is a lookup by id and
    // not a subquery that MySQL may evaluate per row.
    const execute = async (trx: Kysely<Database>): Promise<boolean> => {
      // On MySQL both reads lock, the user first, as `lockPrimary` does. An
      // account that is unlinked or linked meanwhile waits, or is waited for,
      // and is then kept or deleted as a whole.
      const mysql = isMysql(trx);
      await trx
        .selectFrom("users")
        .select("users.user_id")
        .where("users.tenant_id", "=", tenant_id)
        .where("users.user_id", "=", user_id)
        .$if(mysql, (qb) => qb.forUpdate())
        .execute();
      const linkedIds = async () => {
        const linked = await trx
          .selectFrom("users")
          .select("users.user_id")
          .where("users.tenant_id", "=", tenant_id)
          .where("users.linked_to", "=", user_id)
          .$if(mysql, (qb) => qb.forUpdate())
          .execute();
        return linked.map((user) => user.user_id);
      };

      // The user goes last, and up to ID_CHUNK accounts in one statement.
      // Without transactions (D1), an interrupted delete then still finds the
      // linked accounts when it is run again.
      const results = await deleteAccounts(trx, tenant_id, user_id, [
        ...(await linkedIds()),
        user_id,
      ]);

      // Without transactions, an account can be linked while the others are
      // deleted. Once the user is gone, no more are.
      if (!trx.isTransaction) {
        const late = await linkedIds();
        if (late.length > 0)
          await deleteAccounts(trx, tenant_id, user_id, late);
      }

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

    // Companion outbox events need a transaction, as before.
    if (options?.outboxEvents?.length && !db.isTransaction) {
      return retryLockConflicts(() => db.transaction().execute(execute));
    }
    // Otherwise one transaction for the whole cascade where the database
    // supports it, so a failed delete leaves the user, its linked accounts and
    // everything stored for them in place.
    const run = () => inTransactionWhereSupported(db, databaseOptions, execute);
    // Only a whole transaction can run again: the caller's own isn't, and
    // without one a part of the deletes is already stored.
    return db.isTransaction || !databaseOptions.useTransactions
      ? run()
      : retryLockConflicts(run);
  };
}
