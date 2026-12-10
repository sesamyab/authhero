import { Kysely } from "kysely";
import { Database, databaseOptions } from "../db";

/**
 * Runs `fn` in one transaction where the database can begin one, joining the
 * caller's transaction when there is one.
 *
 * A driver without interactive transactions (kysely-d1 on D1) fails while
 * beginning it, before `fn` runs, even with the default options. On that
 * error only, `fn` runs as plain statements, as it would with
 * `useTransactions: false`. Any other failure, including one while beginning
 * the transaction, is rethrown, and once `fn` has started it rolls back.
 */
// kysely-d1's `beginTransaction()` error.
const UNSUPPORTED_TRANSACTIONS = /transactions are not supported/i;

function isUnsupportedTransactions(err: unknown): boolean {
  return err instanceof Error && UNSUPPORTED_TRANSACTIONS.test(err.message);
}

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
    if (started || !isUnsupportedTransactions(err)) throw err;
    return fn(db);
  }
}
