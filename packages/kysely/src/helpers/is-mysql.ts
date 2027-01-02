import { Kysely, MysqlAdapter } from "kysely";
import { Database } from "../db";

/** Whether the database takes row locks with `SELECT … FOR UPDATE`. */
export function isMysql(db: Kysely<Database>): boolean {
  return db.getExecutor().adapter instanceof MysqlAdapter;
}
