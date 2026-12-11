import { Kysely, sql } from "kysely";
import { Database } from "../../src/db";

/**
 * SCIM configurations of SAML connections were stored with
 * `user_id_attribute = externalId`, the default for every strategy. The default
 * for SAML is now `userName`, which normally equals the NameID a login builds
 * the user id from (#1919). Move those configurations over, but only where
 * certainly nobody has been provisioned. All others keep their value.
 *
 * The users of a connection can't be told apart reliably: they keep the name
 * it had when they were created, so after a rename they seem to belong to no
 * connection, or to another one that uses the old name now. And a user created
 * without an externalId has no row in `scim_external_ids`. So a configuration
 * only changes when its tenant has no SAML user at all. Every user SCIM or a
 * login creates on a SAML connection has an id starting with `samlp|`.
 *
 * It is one statement, so a user created meanwhile can't slip in between the
 * check and the update, and the SQL export contains all of it. It is safe on a
 * large `users` table: the check reads only the `samlp|` range of the
 * (tenant_id, user_id) primary key and stops at the first row, which is also
 * the only row MySQL locks. The LIMIT in a scalar subquery guarantees that;
 * MySQL could turn a NOT EXISTS into a join that reads the whole range.
 *
 * Idempotent: an updated configuration no longer matches.
 */
export async function up(db: Kysely<Database>): Promise<void> {
  const mysql = isMysql(db);

  // MySQL's collation doesn't sort punctuation in ASCII order, so the range
  // has to be a LIKE there. SQLite can't answer a LIKE from the index, so it
  // gets the range up to `samlp}`, the next character.
  const isSamlUser = mysql
    ? sql`u.user_id LIKE 'samlp|%'`
    : sql`u.user_id >= 'samlp|' AND u.user_id < 'samlp}'`;
  const now = mysql
    ? sql.lit(new Date().toISOString())
    : sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

  await sql`
    UPDATE scim_configurations
    SET user_id_attribute = 'userName', updated_at = ${now}
    WHERE user_id_attribute = 'externalId'
      AND EXISTS (
        SELECT 1 FROM connections c
        WHERE c.tenant_id = scim_configurations.tenant_id
          AND c.id = scim_configurations.connection_id
          AND c.strategy = 'samlp'
      )
      AND (
        SELECT u.user_id FROM users u
        WHERE u.tenant_id = scim_configurations.tenant_id
          AND ${isSamlUser}
        LIMIT 1
      ) IS NULL
  `.execute(db);
}

// Whether the configured dialect speaks MySQL: its compiler quotes
// identifiers with backticks, SQLite's with double quotes. Read from the
// compiler rather than probed with a query, because the SQL export answers
// every query.
function isMysql(db: Kysely<Database>): boolean {
  return db.selectFrom("users").select("user_id").compile().sql.includes("`");
}

export async function down(_db: Kysely<Database>): Promise<void> {
  // Data-only: the previous value can't be told apart from a deliberate
  // `userName`, so there is nothing to reverse.
}
