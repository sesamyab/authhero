import { Kysely } from "kysely";
import { Database, databaseOptions } from "../db";

/**
 * Runs `fn` in one transaction where the database can begin one, joining the
 * caller's transaction when there is one.
 *
 * A driver without interactive transactions (kysely-d1 on D1) fails while
 * beginning it, before `fn` runs, even with the default options. `fn` then
 * runs as plain statements, as it would with `useTransactions: false`. Once
 * `fn` has started, a failure rolls back and is rethrown.
 */
export async function inTransactionWhereSupported<T>(
  db: Kysely<Database>,
  options: databaseOptions,
  fn: (trx: Kysely<Database>) => Promise<T>,
): Promise<T> {
  if (db.isTransaction || !options.useTransactions) return fn(db);

  let started = false;
  try {
    return await db.transaction().execute((trx) => {
      started = true;
      return fn(trx);
    });
  } catch (err) {
    if (started) throw err;
    return fn(db);
  }
}
