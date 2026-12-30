import type { Kysely } from "kysely";
import type { ErasureStorageTables } from "../../../adapter-interfaces/test-utils/erasure-storage-conformance";
import type { Database } from "../../src";

const NOW = "2026-01-01T00:00:00.000Z";

export function erasureTables(db: Kysely<Database>): ErasureStorageTables {
  return {
    keys: () => db.selectFrom("user_keys").selectAll().execute(),
    tombstoneCount: async () =>
      (await db.selectFrom("tombstones").select("entity_id").execute()).length,
    addKey: async (tenant_id, key) => {
      await db
        .insertInto("user_keys")
        .values({ tenant_id, ...key })
        .execute();
    },
    addSubject: async (tenant_id, subject_id, user_id) => {
      await db
        .insertInto("user_subjects")
        .values({
          tenant_id,
          subject_id,
          user_id,
          status: "active",
          auth_generation: 1,
          link_revision: 0,
          created_at: NOW,
          updated_at: NOW,
        })
        .execute();
    },
    setSubject: async (tenant_id, subject_id, values) => {
      await db
        .updateTable("user_subjects")
        .set(values)
        .where("tenant_id", "=", tenant_id)
        .where("subject_id", "=", subject_id)
        .execute();
    },
  };
}
