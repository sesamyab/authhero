import { Kysely } from "kysely";
import { Database, databaseOptions } from "../db";
import { inTransactionWhereSupported } from "../helpers/transaction-where-supported";

export function remove(
  db: Kysely<Database>,
  options: databaseOptions = { useTransactions: true },
) {
  return async (tenant_id: string): Promise<boolean> => {
    // The group tables have no foreign key to tenants, so their rows are
    // removed here, in one transaction with the tenant row: a failure leaves
    // the tenant and all of its group rows in place. Without transactions
    // (D1) they still go first, so removing the tenant again finishes the
    // cleanup. group_closure goes after groups, keeping the tree writes' lock
    // order (group rows before closure rows).
    const execute = async (trx: Kysely<Database>): Promise<boolean> => {
      for (const table of [
        "group_roles",
        "user_groups",
        "groups",
        "group_closure",
      ] as const) {
        await trx
          .deleteFrom(table)
          .where("tenant_id", "=", tenant_id)
          .execute();
      }

      const results = await trx
        .deleteFrom("tenants")
        .where("tenants.id", "=", tenant_id)
        .execute();

      return results.length === 1;
    };

    return inTransactionWhereSupported(db, options, execute);
  };
}
