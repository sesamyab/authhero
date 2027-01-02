import { Kysely } from "kysely";
import { HTTPException } from "hono/http-exception";
import { Database } from "../db";
import { isMysql } from "../helpers/is-mysql";

/**
 * Call before writing `linked_to`, in the same transaction. Waits for a
 * deletion of the primary that is in progress, and refuses the link when the
 * primary is gone, so that no account points at a deleted user.
 *
 * MySQL only. SQLite runs one transaction at a time, so there the caller's own
 * check still holds when it writes.
 */
export async function lockPrimary(
  trx: Kysely<Database>,
  tenant_id: string,
  primary_id: string,
): Promise<void> {
  if (!isMysql(trx)) return;
  const primary = await trx
    .selectFrom("users")
    .select("users.user_id")
    .where("users.tenant_id", "=", tenant_id)
    .where("users.user_id", "=", primary_id)
    .forUpdate()
    .executeTakeFirst();
  if (!primary) {
    throw new HTTPException(400, { message: "Primary user does not exist" });
  }
}
