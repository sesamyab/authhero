import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import createAdapters from "@authhero/drizzle";
import * as schema from "@authhero/drizzle/schema/sqlite";
import {
  fetchAll,
  formatSyncManagementApiResult,
  syncManagementApi,
  type Tenant,
} from "authhero";

// Migrations are pre-generated and shipped with the @authhero/drizzle package.
// The schema is managed by AuthHero — do not generate your own migrations.
const migrationsFolder = "node_modules/@authhero/drizzle/drizzle";

async function migrateDb() {
  const sqlite = new Database("db.sqlite");
  const db = drizzle(sqlite, { schema });

  console.log("Running migrations...");

  try {
    migrate(db, { migrationsFolder });
    console.log("✅ All migrations completed successfully");

    // An upgrade can also bring new Management API scopes. Add them to the
    // tenants that are already there, and to their admin role. Does nothing on
    // an empty database: the seed creates everything up to date.
    const adapters = createAdapters(db);
    const tenants = await fetchAll<Tenant>(
      (params) => adapters.tenants.list(params),
      "tenants",
      { maxItems: -1 },
    );
    for (const { id } of tenants) {
      const result = await syncManagementApi(adapters, { tenantId: id });
      if (result.resourceServer.found && !result.upToDate) {
        console.log(
          `Tenant "${id}":\n${formatSyncManagementApiResult(result)}`,
        );
        console.log("Log in again to get the new permissions.");
      }
    }
  } catch (error) {
    console.error("Migration failed:", error);
    process.exitCode = 1;
  } finally {
    sqlite.close();
  }
}

migrateDb();
