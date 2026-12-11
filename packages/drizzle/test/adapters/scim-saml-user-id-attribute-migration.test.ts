import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

const dir = path.join(__dirname, "../../drizzle");
const TARGET = "0033_scim_saml_user_id_attribute.sql";
const BEFORE = "2026-01-01T00:00:00.000Z";

function statementsOf(file: string): string[] {
  return fs
    .readFileSync(path.join(dir, file), "utf-8")
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function apply(sqlite: Database.Database, file: string) {
  for (const statement of statementsOf(file)) sqlite.exec(statement);
}

function setup() {
  const sqlite = new Database(":memory:");
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files.slice(0, files.indexOf(TARGET))) apply(sqlite, file);
  for (const tenant of ["t1", "t2"]) {
    sqlite
      .prepare(
        "INSERT INTO tenants (id, friendly_name, audience, sender_email, sender_name, created_at, updated_at) VALUES (?, ?, 'a', 'a@example.com', 'A', ?, ?)",
      )
      .run(tenant, tenant, BEFORE, BEFORE);
  }

  return {
    sqlite,
    connection(
      id: string,
      options: { strategy?: string; attribute?: string; name?: string } = {},
    ) {
      sqlite
        .prepare(
          "INSERT INTO connections (id, tenant_id, name, strategy, created_at, updated_at) VALUES (?, 't1', ?, ?, ?, ?)",
        )
        .run(
          id,
          options.name ?? id,
          options.strategy ?? "samlp",
          BEFORE,
          BEFORE,
        );
      sqlite
        .prepare(
          "INSERT INTO scim_configurations (connection_id, tenant_id, user_id_attribute, created_at, updated_at) VALUES (?, 't1', ?, ?, ?)",
        )
        .run(id, options.attribute ?? "externalId", BEFORE, BEFORE);
    },
    user(user_id: string, connection: string, tenant = "t1") {
      sqlite
        .prepare(
          "INSERT INTO users (user_id, tenant_id, provider, connection, email_verified, is_social, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 0, ?, ?)",
        )
        .run(
          user_id,
          tenant,
          user_id.split("|")[0],
          connection,
          BEFORE,
          BEFORE,
        );
    },
    mapping(connection_id: string, user_id: string) {
      sqlite
        .prepare(
          "INSERT INTO scim_external_ids (tenant_id, connection_id, external_id, user_id, created_at) VALUES ('t1', ?, 'ext', ?, ?)",
        )
        .run(connection_id, user_id, BEFORE);
    },
    rows(): Record<string, string> {
      return Object.fromEntries(
        sqlite
          .prepare<[], { connection_id: string; user_id_attribute: string }>(
            "SELECT connection_id, user_id_attribute FROM scim_configurations",
          )
          .all()
          .map((row) => [row.connection_id, row.user_id_attribute]),
      );
    },
  };
}

describe("0033_scim_saml_user_id_attribute migration", () => {
  it("moves only SAML configurations without users to userName", () => {
    const db = setup();
    db.connection("empty");
    db.connection("oidc-empty", { strategy: "oidc" });
    db.connection("explicit", { attribute: "emails[primary eq true].value" });
    // Provisioned without an externalId, so scim_external_ids has no row.
    db.connection("provisioned");
    db.user("samlp|5f7c8ec7c33c6c004bbafe82", "provisioned");
    db.connection("logged-in");
    db.user("samlp|logged-in|alice@example.com", "logged-in");
    // Renamed, and its old name is used by another connection now.
    db.connection("renamed", { name: "new-name" });
    db.user("samlp|5f7c8ec7c33c6c004bbafe83", "logged-in");
    db.mapping("renamed", "samlp|5f7c8ec7c33c6c004bbafe83");
    // The only provisioned user was deleted outside SCIM.
    db.connection("user-deleted");
    db.mapping("user-deleted", "samlp|5f7c8ec7c33c6c004bbafe84");
    // Same connection name in another tenant, and another strategy's user.
    db.connection("neighbour");
    db.user("samlp|neighbour|bob", "neighbour", "t2");
    db.user("auth2|1", "Username-Password-Authentication");

    apply(db.sqlite, TARGET);
    const expected = {
      empty: "userName",
      "user-deleted": "userName",
      neighbour: "userName",
      "oidc-empty": "externalId",
      explicit: "emails[primary eq true].value",
      provisioned: "externalId",
      "logged-in": "externalId",
      renamed: "externalId",
    };
    expect(db.rows()).toEqual(expected);

    const touched = db.sqlite
      .prepare<
        [],
        { connection_id: string; updated_at: string }
      >("SELECT connection_id, updated_at FROM scim_configurations WHERE updated_at <> '2026-01-01T00:00:00.000Z' ORDER BY connection_id")
      .all();
    expect(touched.map((row) => row.connection_id)).toEqual([
      "empty",
      "neighbour",
      "user-deleted",
    ]);
    for (const { updated_at } of touched) {
      expect(new Date(updated_at).toISOString()).toBe(updated_at);
    }

    // Safe to run again.
    apply(db.sqlite, TARGET);
    expect(db.rows()).toEqual(expected);
  });

  it("skips a tenant with a SAML user it can't attribute", () => {
    const db = setup();
    // Renamed after provisioning a user without an externalId.
    db.connection("renamed", { name: "new-name" });
    db.user("samlp|5f7c8ec7c33c6c004bbafe83", "old-name");
    apply(db.sqlite, TARGET);
    expect(db.rows()).toEqual({ renamed: "externalId" });
  });

  it("does nothing without SCIM configurations", () => {
    const db = setup();
    db.user("samlp|corp|alice", "corp");
    apply(db.sqlite, TARGET);
    expect(db.rows()).toEqual({});
  });

  it("reads the users table only through the samlp id range", () => {
    const { sqlite } = setup();
    const plan = statementsOf(TARGET).flatMap((statement) =>
      sqlite
        .prepare<[], { detail: string }>(`EXPLAIN QUERY PLAN ${statement}`)
        .all()
        .map((row) => row.detail),
    );
    const users = plan.filter((detail) => /\bu\b/.test(detail));
    expect(users).toHaveLength(1);
    expect(users[0]).toMatch(/SEARCH u .*\(user_id>\? AND user_id<\?\)/);
  });
});
