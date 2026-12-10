import { Kysely } from "kysely";
import { Database } from "../db";

export function remove(db: Kysely<Database>) {
  return async (tenant_id: string): Promise<boolean> => {
    // The group tables have no foreign key to tenants, so their rows are
    // removed here. They go first: if a delete fails, the tenant is still
    // there and removing it again finishes the cleanup.
    for (const table of ["group_roles", "user_groups", "groups"] as const) {
      await db.deleteFrom(table).where("tenant_id", "=", tenant_id).execute();
    }

    const results = await db
      .deleteFrom("tenants")
      .where("tenants.id", "=", tenant_id)
      .execute();

    return results.length === 1;
  };
}
