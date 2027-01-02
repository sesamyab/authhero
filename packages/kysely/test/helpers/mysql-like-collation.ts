import type SQLite from "better-sqlite3";

/** Roughly how `utf8mb4_0900_ai_ci`, MySQL's default collation, reads a text. */
function fold(text: unknown): unknown {
  return typeof text === "string"
    ? text
        .normalize("NFKD")
        .replace(/[\p{M}\p{Cf}]/gu, "")
        .replace(/ß/g, "ss")
        .toLowerCase()
    : text;
}

const COLUMNS =
  /"(?:users"\."(?:user_id|linked_to|email|username|phone_number|connection)|external_id)" !?= \?/g;

/**
 * Makes `=` and the unique indexes of the user identifiers in a migrated
 * SQLite database work as they do on MySQL with its default collation.
 */
export function useMysqlLikeCollation(
  sqlite: SQLite.Database,
): SQLite.Database {
  sqlite.function("mysql_fold", { deterministic: true }, fold);
  sqlite.exec(`
    create unique index users_id_folded on users (tenant_id, mysql_fold(user_id));
    create unique index users_email_folded on users (mysql_fold(email), provider, tenant_id);
    create unique index users_username_folded on users (mysql_fold(username), provider, tenant_id);
  `);
  const prepare = sqlite.prepare.bind(sqlite);
  sqlite.prepare = ((source: string) =>
    prepare(
      source.replace(COLUMNS, (match) =>
        match.replace(/^(.*) (!?=) \?$/, "mysql_fold($1) $2 mysql_fold(?)"),
      ),
    )) as typeof sqlite.prepare;
  return sqlite;
}
