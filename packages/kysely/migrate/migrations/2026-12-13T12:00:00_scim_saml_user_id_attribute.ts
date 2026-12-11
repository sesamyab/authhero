import { Kysely, sql } from "kysely";
import { Database } from "../../src/db";
import { migrationLog } from "../log";

/**
 * SCIM configurations of SAML connections were stored with
 * `user_id_attribute = externalId`, the default for every strategy. The default
 * for SAML is now `userName`, which normally equals the NameID a login builds
 * the user id from (#1919). Move those configurations over, but only where
 * nobody has been provisioned yet. All others keep their value.
 *
 * Nothing marks a user as provisioned: `scim_external_ids` has no row for a
 * user created without an externalId. So a configuration is left alone when:
 *
 *   - the tenant has a `samlp|` user that doesn't belong to one of its other
 *     connections. That is a user of this connection, or one whose connection
 *     was renamed or deleted and that could have been this one, since users
 *     keep the connection name they were created with; or
 *   - `scim_external_ids` maps an existing user to the connection. This covers
 *     a renamed connection whose old name is used by another one now.
 *
 * Idempotent: an updated configuration no longer matches.
 */
export async function up(db: Kysely<Database>): Promise<void> {
  if (isMysql(db)) {
    await updateMysql(db);
  } else {
    await updateSqlite(db);
  }
}

// Whether the configured dialect speaks MySQL: its compiler quotes
// identifiers with backticks, SQLite's with double quotes. Read from the
// compiler rather than probed with a query, because the SQL export answers
// every query.
function isMysql(db: Kysely<Database>): boolean {
  return db.selectFrom("users").select("user_id").compile().sql.includes("`");
}

/**
 * A single statement, so the SQL export contains the whole migration. Like
 * the MySQL variant it reads only the `samlp|` range of the users key: up to
 * `samlp}`, the next character.
 */
async function updateSqlite(db: Kysely<Database>): Promise<void> {
  await sql`
    UPDATE scim_configurations
    SET user_id_attribute = 'userName',
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE user_id_attribute = 'externalId'
      AND EXISTS (
        SELECT 1 FROM connections c
        WHERE c.tenant_id = scim_configurations.tenant_id
          AND c.id = scim_configurations.connection_id
          AND c.strategy = 'samlp'
      )
      AND NOT EXISTS (
        SELECT 1 FROM scim_external_ids e
        JOIN users m ON m.tenant_id = e.tenant_id AND m.user_id = e.user_id
        WHERE e.tenant_id = scim_configurations.tenant_id
          AND e.connection_id = scim_configurations.connection_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM users u
        WHERE u.tenant_id = scim_configurations.tenant_id
          AND u.user_id >= 'samlp|' AND u.user_id < 'samlp}'
          AND NOT EXISTS (
            SELECT 1 FROM connections o
            WHERE o.tenant_id = u.tenant_id
              AND o.name = u.connection
              AND o.id <> scim_configurations.connection_id
          )
      )
  `.execute(db);
}

/**
 * Same rule, in steps that are safe on a large `users` table:
 *
 *   - The candidates are read first, from the two small tables. Without a SAML
 *     connection that has SCIM configured, `users` is never read.
 *   - The user checks are plain SELECTs, which take no locks. As a subquery of
 *     the UPDATE they would lock every row they scan. A user provisioned
 *     between the check and the UPDATE keeps their id, as any existing user
 *     does: the attribute only affects users provisioned later.
 *   - The main check reads only the `samlp|` range of the (tenant_id, user_id)
 *     primary key and stops at the first match. It is a LIKE rather than a
 *     `>=`/`<` range because MySQL's collation doesn't sort punctuation in
 *     ASCII order.
 */
async function updateMysql(db: Kysely<Database>): Promise<void> {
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
    ])
    .execute();

  let updated = 0;
  for (const { tenant_id, connection_id } of candidates) {
    const mapped = await db
      .selectFrom("scim_external_ids as e")
      .innerJoin("users as m", (join) =>
        join
          .onRef("m.tenant_id", "=", "e.tenant_id")
          .onRef("m.user_id", "=", "e.user_id"),
      )
      .select("e.user_id")
      .where("e.tenant_id", "=", tenant_id)
      .where("e.connection_id", "=", connection_id)
      .limit(1)
      .executeTakeFirst();
    if (mapped) continue;

    const user = await db
      .selectFrom("users as u")
      .select("u.user_id")
      .where("u.tenant_id", "=", tenant_id)
      .where("u.user_id", "like", "samlp|%")
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom("connections as o")
              .select("o.id")
              .whereRef("o.tenant_id", "=", "u.tenant_id")
              .whereRef("o.name", "=", "u.connection")
              .where("o.id", "<>", connection_id),
          ),
        ),
      )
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
      // Don't overwrite a concurrent change.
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
