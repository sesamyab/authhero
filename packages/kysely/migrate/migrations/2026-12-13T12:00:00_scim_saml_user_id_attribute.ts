import { Kysely } from "kysely";
import { Database } from "../../src/db";
import { migrationLog } from "../log";

/**
 * SCIM configurations of SAML connections were stored with
 * `user_id_attribute = externalId`, the default for every strategy. The default
 * for SAML is now `userName`, which normally equals the NameID a login builds
 * the user id from (#1919). Move those configurations over, but only where
 * nobody has been provisioned yet. All others keep their value.
 *
 * "Nobody" means the connection has no user at all. `scim_external_ids` alone
 * can't tell, because a user provisioned without an externalId has no row
 * there. It is checked too, since its rows follow the connection id and so
 * survive a renamed connection.
 *
 * Safe on a large `users` table:
 *
 *   - The candidates are read first, from the two small tables. Without a SAML
 *     connection that has SCIM configured, `users` is never read.
 *   - The user check runs as a plain SELECT, which takes no locks on MySQL. As
 *     a subquery of the UPDATE it would lock the rows it scans.
 *   - Every user SCIM or a login creates on a SAML connection has an id
 *     starting with `samlp|`, so the check reads only that range of the
 *     (tenant_id, user_id) primary key and stops at the first match. It is a
 *     LIKE rather than a `>=`/`<` range because MySQL's collation doesn't sort
 *     punctuation in ASCII order.
 *
 * Idempotent: an updated configuration is no longer a candidate, and the
 * UPDATE re-checks the old value so it can't overwrite a concurrent edit.
 */
export async function up(db: Kysely<Database>): Promise<void> {
  const candidates = await db
    .selectFrom("scim_configurations")
    .innerJoin("connections", (join) =>
      join
        .onRef("connections.tenant_id", "=", "scim_configurations.tenant_id")
        .onRef("connections.id", "=", "scim_configurations.connection_id"),
    )
    .where("scim_configurations.user_id_attribute", "=", "externalId")
    .where("connections.strategy", "=", "samlp")
    .select([
      "scim_configurations.tenant_id",
      "scim_configurations.connection_id",
      "connections.name",
    ])
    .execute();

  let updated = 0;
  for (const { tenant_id, connection_id, name } of candidates) {
    // Always a string in the table; the flattened row schema types it unknown.
    if (typeof name !== "string") continue;

    const externalId = await db
      .selectFrom("scim_external_ids")
      .select("user_id")
      .where("tenant_id", "=", tenant_id)
      .where("connection_id", "=", connection_id)
      .limit(1)
      .executeTakeFirst();
    if (externalId) continue;

    const user = await db
      .selectFrom("users")
      .select("user_id")
      .where("tenant_id", "=", tenant_id)
      .where("user_id", "like", "samlp|%")
      .where("connection", "=", name)
      .limit(1)
      .executeTakeFirst();
    if (user) continue;

    await db
      .updateTable("scim_configurations")
      .set({
        user_id_attribute: "userName",
        updated_at: new Date().toISOString(),
      })
      .where("tenant_id", "=", tenant_id)
      .where("connection_id", "=", connection_id)
      .where("user_id_attribute", "=", "externalId")
      .execute();
    updated++;
  }

  if (candidates.length > 0) {
    migrationLog(
      `SCIM user_id_attribute: ${updated} of ${candidates.length} SAML configurations moved to userName`,
    );
  }
}

export async function down(_db: Kysely<Database>): Promise<void> {
  // Data-only: the previous value can't be told apart from a deliberate
  // `userName`, so there is nothing to reverse.
}
