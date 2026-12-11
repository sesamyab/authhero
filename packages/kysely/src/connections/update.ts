import { Kysely } from "kysely";
import {
  ConnectionInsert,
  ConnectionInternalFields,
  ConnectionWriteCondition,
  writeWithNextRevision,
} from "@authhero/adapter-interfaces";
import { Database } from "../db";
import { enforceToSql } from "../utils/configInheritance";
import { boolToInt } from "./transform";

export function update(db: Kysely<Database>) {
  return async (
    tenant_id: string,
    connection_id: string,
    connection: Partial<ConnectionInsert> & ConnectionInternalFields,
    condition?: ConnectionWriteCondition,
  ): Promise<boolean> => {
    const { is_system, enforce, self_service, ...rest } = connection;
    // `enabled_clients` is virtual (join-table backed) and not a column.
    delete rest.enabled_clients;

    const sqlConnection = {
      ...rest,
      is_system: is_system !== undefined ? (is_system ? 1 : 0) : undefined,
      show_as_button: boolToInt(rest.show_as_button),
      is_domain_connection: boolToInt(rest.is_domain_connection),
      enforce: enforceToSql(enforce),
    };
    const values = {
      ...sqlConnection,
      options: sqlConnection.options
        ? JSON.stringify(sqlConnection.options)
        : undefined,
      // `undefined` leaves the column alone; `null` clears it.
      self_service:
        self_service === undefined
          ? undefined
          : self_service === null
            ? null
            : JSON.stringify(self_service),
    };

    // `updated_at` is the connection's revision: every write changes it.
    return writeWithNextRevision({
      condition,
      read: async () => {
        const row = await db
          .selectFrom("connections")
          .select("connections.updated_at")
          .where("connections.id", "=", connection_id)
          .where("connections.tenant_id", "=", tenant_id)
          .executeTakeFirst();
        if (!row) return undefined;
        const { updated_at } = row;
        return {
          updated_at: typeof updated_at === "string" ? updated_at : null,
        };
      },
      write: async (previous, next) => {
        const query = db
          .updateTable("connections")
          .set({ ...values, updated_at: next })
          .where("connections.id", "=", connection_id)
          .where("connections.tenant_id", "=", tenant_id);
        const result = await (
          previous === null
            ? query.where("connections.updated_at", "is", null)
            : query.where("connections.updated_at", "=", previous)
        ).executeTakeFirst();
        return Number(result.numUpdatedRows) > 0;
      },
    });
  };
}
