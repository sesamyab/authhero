import { describe, expect, it } from "vitest";
import { Kysely, SqliteDialect, sql } from "kysely";
import SQLite from "better-sqlite3";
import {
  Database,
  formatMigrationPlan,
  migrateToLatest,
  planMigrations,
} from "../src";
import migrations from "../migrate/migrations";

function createDb() {
  return new Kysely<Database>({
    dialect: new SqliteDialect({ database: new SQLite(":memory:") }),
  });
}

async function tableNames(db: Kysely<Database>): Promise<string[]> {
  const { rows } = await sql<{
    name: string;
  }>`SELECT name FROM sqlite_master WHERE type = 'table'`.execute(db);
  return rows.map((row) => row.name);
}

async function columnNames(
  db: Kysely<Database>,
  table: string,
): Promise<string[]> {
  const { rows } = await sql<{
    name: string;
  }>`SELECT name FROM pragma_table_info(${table})`.execute(db);
  return rows.map((row) => row.name);
}

describe("planMigrations", () => {
  it("lists every migration on an empty database without writing anything", async () => {
    const db = createDb();

    const plan = await planMigrations(db);

    expect(plan.executed).toEqual([]);
    expect(plan.pending.map((it) => it.name)).toEqual(Object.keys(migrations));
    const baseline = plan.pending[0]!;
    expect(baseline.error).toBeUndefined();
    expect(
      baseline.statements.some((it) => /^create table "users"/.test(it.sql)),
    ).toBe(true);

    // Not even the kysely_migration bookkeeping tables.
    expect(await tableNames(db)).toEqual([]);
    await db.destroy();
  });

  it("reports nothing pending on a migrated database", async () => {
    const db = createDb();
    await migrateToLatest(db, false);

    const plan = await planMigrations(db);

    expect(plan.pending).toEqual([]);
    expect(plan.executed).toEqual(Object.keys(migrations));
    expect(formatMigrationPlan(plan)).toMatch(/up to date/);
    await db.destroy();
  });

  it("plans only the migrations that have not run", async () => {
    const db = createDb();
    await migrateToLatest(db, false);
    // The last migrations are rolled back together: a pending migration
    // may not sort before an executed one.
    const pending = [
      "2026-11-23T12:00:00_client_registration_token_invites",
      "2026-11-24T12:00:00_theme_dark",
      "2026-11-24T13:00:00_branding_legal_links",
      "2026-12-01T12:00:00_branding_dark_mode_toggle",
      "2026-12-01T13:00:00_theme_logo_placement",
      "2026-12-07T12:00:00_branding_powered_by_logo",
      "2026-12-09T12:00:00_branding_powered_by_logo_dark",
      "2026-12-10T12:00:00_branding_powered_by_logo_link",
      "2026-12-11T12:00:00_groups",
      "2026-12-12T12:00:00_group_closure",
      "2026-12-13T12:00:00_scim_saml_user_id_attribute",
      "2026-12-14T12:00:00_directory_provisionings",
      "2026-12-23T12:00:00_logs_column_lengths",
      "2026-12-28T12:00:00_tenant_management_api_rate_limit",
      "2026-12-29T12:00:00_erasure_storage",
      "2026-12-30T12:00:00_scim_external_ids_user_index",
    ] as const;
    for (const name of [...pending].reverse()) {
      await migrations[name].down(db);
      await sql`DELETE FROM kysely_migration WHERE name = ${name}`.execute(db);
    }

    const columns = async () =>
      (
        await sql<{
          name: string;
        }>`PRAGMA table_info(client_registration_tokens)`.execute(db)
      ).rows.map((row) => row.name);

    const plan = await planMigrations(db);

    expect(plan.pending.map((it) => it.name)).toEqual([...pending]);
    expect(plan.pending.every((it) => it.error === undefined)).toBe(true);
    const output = formatMigrationPlan(plan);
    expect(output).toMatch(
      /alter table "themes" add column "colors_dark_primary_button"/i,
    );
    expect(await columnNames(db, "themes")).not.toContain(
      "colors_dark_primary_button",
    );
    for (const column of ["name", "created_by", "source"]) {
      expect(output).toMatch(
        new RegExp(
          `alter table "client_registration_tokens" add column "${column}"`,
          "i",
        ),
      );
      expect(await columns()).not.toContain(column);
    }

    for (const table of ["groups", "user_groups", "group_roles"]) {
      expect(output).toMatch(
        new RegExp(`create table if not exists "${table}"`, "i"),
      );
      expect(await tableNames(db)).not.toContain(table);
    }
    expect(output).toMatch(/create unique index "groups_connection_name_uq"/i);
    expect(output).toMatch(/create table if not exists "group_closure"/i);
    expect(output).toMatch(/create index "groups_parent_idx"/i);

    // The real run still applies it afterwards.
    await migrateToLatest(db, false);
    for (const table of [
      "groups",
      "user_groups",
      "group_roles",
      "group_closure",
      "directory_provisionings",
    ]) {
      expect(await tableNames(db)).toContain(table);
    }
    for (const column of ["name", "created_by", "source"]) {
      expect(await columns()).toContain(column);
    }
    expect(await columnNames(db, "themes")).toContain(
      "colors_dark_primary_button",
    );
    await db.destroy();
  });
});

describe("2026-11-20T12:00:00_self_service_sso", () => {
  it("can be re-run when its tables and indexes already exist", async () => {
    const db = createDb();
    await migrateToLatest(db, false);
    await expect(
      migrations["2026-11-20T12:00:00_self_service_sso"].up(db),
    ).resolves.toBeUndefined();
    await db.destroy();
  });
});

describe("2026-12-11T12:00:00_groups", () => {
  it("can be rolled back and re-run when its tables and indexes already exist", async () => {
    const db = createDb();
    await migrateToLatest(db, false);
    const name = "2026-12-11T12:00:00_groups";
    await expect(migrations[name].up(db)).resolves.toBeUndefined();

    await migrations[name].down(db);
    for (const table of ["groups", "user_groups", "group_roles"]) {
      expect(await tableNames(db)).not.toContain(table);
    }
    await migrations[name].up(db);
    expect(await columnNames(db, "group_roles")).toEqual(
      expect.arrayContaining(["group_id", "role_id", "organization_id"]),
    );
    await db.destroy();
  });
});

describe("2026-12-12T12:00:00_group_closure", () => {
  it("backfills self-rows, and can be rolled back and re-run", async () => {
    const db = createDb();
    await migrateToLatest(db, false);
    const name = "2026-12-12T12:00:00_group_closure";
    await migrations[name].down(db);
    expect(await tableNames(db)).not.toContain("group_closure");

    // A group created before nesting existed.
    const now = new Date().toISOString();
    await db
      .insertInto("groups")
      .values({
        tenant_id: "t1",
        id: "grp_existing12345678",
        type: "tenant",
        connection_id: "",
        external_id: null,
        name: "Existing",
        description: null,
        metadata: null,
        parent_id: null,
        created_at: now,
        updated_at: now,
      })
      .execute();

    await migrations[name].up(db);
    // Re-running is a no-op.
    await migrations[name].up(db);
    const rows = await db.selectFrom("group_closure").selectAll().execute();
    expect(rows).toEqual([
      {
        tenant_id: "t1",
        ancestor_id: "grp_existing12345678",
        descendant_id: "grp_existing12345678",
        depth: 0,
      },
    ]);
    await db.destroy();
  });
});

describe("2026-11-24T12:00:00_theme_dark", () => {
  it("adds the dark theme columns, and can be rolled back and re-run", async () => {
    const db = createDb();
    await migrateToLatest(db, false);
    const name = "2026-11-24T12:00:00_theme_dark";
    expect(await columnNames(db, "themes")).toContain(
      "colors_dark_primary_button",
    );
    expect(await columnNames(db, "branding")).toContain("favicon_url_dark");

    await migrations[name].down(db);
    expect(await columnNames(db, "themes")).not.toContain(
      "colors_dark_primary_button",
    );
    expect(await columnNames(db, "branding")).not.toContain("favicon_url_dark");

    await migrations[name].up(db);
    // Re-running on an up-to-date schema is a no-op.
    await expect(migrations[name].up(db)).resolves.toBeUndefined();
    expect(await columnNames(db, "themes")).toContain(
      "colors_dark_primary_button",
    );
    await db.destroy();
  });
});

describe("2026-11-24T13:00:00_branding_legal_links", () => {
  it("adds the branding legal link columns, and can be rolled back and re-run", async () => {
    const db = createDb();
    await migrateToLatest(db, false);
    const name = "2026-11-24T13:00:00_branding_legal_links";
    expect(await columnNames(db, "branding")).toEqual(
      expect.arrayContaining(["terms_url", "privacy_url"]),
    );

    await migrations[name].down(db);
    expect(await columnNames(db, "branding")).not.toContain("terms_url");
    expect(await columnNames(db, "branding")).not.toContain("privacy_url");

    await migrations[name].up(db);
    await expect(migrations[name].up(db)).resolves.toBeUndefined();
    expect(await columnNames(db, "branding")).toContain("privacy_url");
    await db.destroy();
  });
});

describe("2026-12-01T12:00:00_branding_dark_mode_toggle", () => {
  it("adds the dark_mode_toggle column, and can be rolled back and re-run", async () => {
    const db = createDb();
    await migrateToLatest(db, false);
    const name = "2026-12-01T12:00:00_branding_dark_mode_toggle";
    expect(await columnNames(db, "branding")).toContain("dark_mode_toggle");

    await migrations[name].down(db);
    expect(await columnNames(db, "branding")).not.toContain("dark_mode_toggle");

    await migrations[name].up(db);
    await expect(migrations[name].up(db)).resolves.toBeUndefined();
    expect(await columnNames(db, "branding")).toContain("dark_mode_toggle");
    await db.destroy();
  });
});

describe("2026-12-01T13:00:00_theme_logo_placement", () => {
  it("adds the nullable logo placement column and supports rollback and re-run", async () => {
    const db = createDb();
    await migrateToLatest(db, false);
    const migration = migrations["2026-12-01T13:00:00_theme_logo_placement"];
    const column = "page_background_logo_placement";
    const columnInfo = async () =>
      (
        await sql<{ notnull: number }>`
        SELECT "notnull" FROM pragma_table_info('themes') WHERE name = ${column}
      `.execute(db)
      ).rows;

    expect(await columnInfo()).toEqual([{ notnull: 0 }]);
    await migration.down(db);
    expect(await columnInfo()).toEqual([]);
    await migration.up(db);
    await expect(migration.up(db)).resolves.toBeUndefined();
    expect(await columnInfo()).toEqual([{ notnull: 0 }]);
    await db.destroy();
  });
});

describe("2026-12-07T12:00:00_branding_powered_by_logo", () => {
  it("adds the powered_by_logo_url column, and can be rolled back and re-run", async () => {
    const db = createDb();
    await migrateToLatest(db, false);
    const name = "2026-12-07T12:00:00_branding_powered_by_logo";
    expect(await columnNames(db, "branding")).toContain("powered_by_logo_url");

    await migrations[name].down(db);
    expect(await columnNames(db, "branding")).not.toContain(
      "powered_by_logo_url",
    );

    await migrations[name].up(db);
    await expect(migrations[name].up(db)).resolves.toBeUndefined();
    expect(await columnNames(db, "branding")).toContain("powered_by_logo_url");
    await db.destroy();
  });
});

describe("2026-12-09T12:00:00_branding_powered_by_logo_dark", () => {
  it("adds the powered_by_logo_url_dark column, and can be rolled back and re-run", async () => {
    const db = createDb();
    await migrateToLatest(db, false);
    const name = "2026-12-09T12:00:00_branding_powered_by_logo_dark";
    expect(await columnNames(db, "branding")).toContain(
      "powered_by_logo_url_dark",
    );

    await migrations[name].down(db);
    expect(await columnNames(db, "branding")).not.toContain(
      "powered_by_logo_url_dark",
    );

    await migrations[name].up(db);
    await expect(migrations[name].up(db)).resolves.toBeUndefined();
    expect(await columnNames(db, "branding")).toContain(
      "powered_by_logo_url_dark",
    );
    await db.destroy();
  });
});

describe("2026-12-10T12:00:00_branding_powered_by_logo_link", () => {
  it("adds the powered_by_logo_link_url column, and can be rolled back and re-run", async () => {
    const db = createDb();
    await migrateToLatest(db, false);
    const name = "2026-12-10T12:00:00_branding_powered_by_logo_link";
    expect(await columnNames(db, "branding")).toContain(
      "powered_by_logo_link_url",
    );

    await migrations[name].down(db);
    expect(await columnNames(db, "branding")).not.toContain(
      "powered_by_logo_link_url",
    );

    await migrations[name].up(db);
    await expect(migrations[name].up(db)).resolves.toBeUndefined();
    expect(await columnNames(db, "branding")).toContain(
      "powered_by_logo_link_url",
    );
    await db.destroy();
  });
});

describe("2026-12-30T12:00:00_scim_external_ids_user_index", () => {
  const name = "2026-12-30T12:00:00_scim_external_ids_user_index";
  const indexNames = async (db: Kysely<Database>) =>
    (
      await sql<{
        name: string;
      }>`SELECT name FROM pragma_index_list('scim_external_ids')`.execute(db)
    ).rows.map((row) => row.name);

  it("adds the index, and can be rolled back and re-run", async () => {
    const db = createDb();
    await migrateToLatest(db, false);
    expect(await indexNames(db)).toContain("scim_external_ids_tenant_user_idx");

    await migrations[name].down(db);
    expect(await indexNames(db)).not.toContain(
      "scim_external_ids_tenant_user_idx",
    );

    await migrations[name].up(db);
    await expect(migrations[name].up(db)).resolves.toBeUndefined();
    expect(await indexNames(db)).toContain("scim_external_ids_tenant_user_idx");
    await db.destroy();
  });
});
