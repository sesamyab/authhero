import { Kysely } from "kysely";
import { UserConnection } from "@authhero/adapter-interfaces";
import { Database } from "../db";

// D1 allows at most 100 bound parameters per statement.
const ID_CHUNK = 90;

export function getConnectionsByIds(db: Kysely<Database>) {
  return async (tenantId: string, ids: string[]): Promise<UserConnection[]> => {
    const unique = [...new Set(ids)];
    const found: UserConnection[] = [];
    for (let i = 0; i < unique.length; i += ID_CHUNK) {
      const rows = await db
        .selectFrom("users")
        .select(["user_id", "connection"])
        .where("tenant_id", "=", tenantId)
        .where("user_id", "in", unique.slice(i, i + ID_CHUNK))
        .execute();
      for (const row of rows) {
        found.push({
          user_id: row.user_id,
          connection: row.connection ?? "",
        });
      }
    }
    return found;
  };
}
