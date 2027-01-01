import { randomBytes } from "node:crypto";
import { Kysely, MysqlDialect, sql } from "kysely";
import { createConnection, createPool } from "mysql2";
import type { Database } from "../../src";
import { isLockConflict } from "../../src/helpers/retry-lock-conflicts";

/**
 * An empty database with a name of its own on the server in `MYSQL_TEST_URL`,
 * for example `mysql://root@127.0.0.1:3306`. It throws without a server: these
 * tests never skip themselves, or CI would stay green without running them.
 */
export async function createMysqlDatabase() {
  const url = process.env.MYSQL_TEST_URL;
  if (!url) {
    throw new Error("MYSQL_TEST_URL is not set. These tests need MySQL 8.4.");
  }
  const { hostname, port, username, password } = new URL(url);
  // The tests need an admin account and create and drop a database.
  if (!["127.0.0.1", "localhost"].includes(hostname)) {
    throw new Error(
      "MYSQL_TEST_URL must be a throwaway server on this machine",
    );
  }
  const server = {
    host: hostname,
    port: Number(port || 3306),
    user: decodeURIComponent(username),
    password: decodeURIComponent(password),
  };
  const name = `authhero_test_${randomBytes(6).toString("hex")}`;

  const run = async (statement: string) => {
    const connection = createConnection(server).promise();
    try {
      await connection.query(statement);
    } finally {
      await connection.end();
    }
  };
  await run(`create database ${name}`);

  // As the PlanetScale driver has it: bigints are strings, and an update counts
  // the rows it changed and not the ones it found.
  const pool = createPool({
    ...server,
    database: name,
    connectionLimit: 30,
    supportBigNumbers: true,
    bigNumberStrings: true,
    flags: ["-FOUND_ROWS"],
  });
  pool.on("connection", (connection) => {
    // On by default since 8.4, and the oldest migrations have such keys.
    connection.query("set session restrict_fk_on_non_standard_key = off");
  });
  let lockConflicts = 0;
  const db = new Kysely<Database>({
    dialect: new MysqlDialect({ pool }),
    log: (event) => {
      if (event.level === "error" && isLockConflict(event.error)) {
        lockConflicts++;
      }
    },
  });

  return {
    db,
    /** Statements that lost a lock conflict so far, also if a retry hid it. */
    lockConflicts: () => lockConflicts,
    version: async () => {
      const { rows } = await sql<{ version: string }>`
        select version() as version
      `.execute(db);
      return rows[0]?.version;
    },
    async drop() {
      await db.destroy();
      await run(`drop database ${name}`);
    },
  };
}
