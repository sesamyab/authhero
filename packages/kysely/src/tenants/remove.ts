import { Kysely } from "kysely";
import { Database, databaseOptions } from "../db";
import { lockTenantTree } from "../groups/tree";
import { inTransactionWhereSupported } from "../helpers/transaction-where-supported";

export function remove(
  db: Kysely<Database>,
  options: databaseOptions = { useTransactions: true },
) {
  return async (tenant_id: string): Promise<boolean> => {
    // These tables have no foreign key to tenants, so their rows are
    // removed here, in one transaction with the tenant row: a failure leaves
    // the tenant and all of these rows in place. Without transactions
    // (D1) they still go first, so removing the tenant again finishes the
    // cleanup. The order is the tree writes' lock order (MySQL): the tenant
    // row first, then group rows, then closure rows, so removing a tenant
    // cannot deadlock against a group move in it.
    const execute = async (trx: Kysely<Database>): Promise<boolean> => {
      await lockTenantTree(trx, tenant_id);
      for (const table of [
        "group_roles",
        "user_groups",
        "groups",
        "group_closure",
        "directory_synchronized_groups",
        "directory_provisionings",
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
