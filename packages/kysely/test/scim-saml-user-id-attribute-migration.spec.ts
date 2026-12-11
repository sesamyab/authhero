import { describe, expect, it } from "vitest";
import {
  DummyDriver,
  Kysely,
  MysqlAdapter,
  MysqlIntrospector,
  MysqlQueryCompiler,
} from "kysely";
import { getTestServer } from "./helpers/test-server";
import { Database } from "../src/db";
import { up } from "../migrate/migrations/2026-12-13T12:00:00_scim_saml_user_id_attribute";

type Server = Awaited<ReturnType<typeof getTestServer>>;

async function setup() {
  const server = await getTestServer();
  for (const id of ["t1", "t2"]) {
    await server.data.tenants.create({
      id,
      friendly_name: id,
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "Sender",
    });
  }
  return server;
}

async function connection(
  { data }: Server,
  id: string,
  options: { strategy?: string; attribute?: string; name?: string } = {},
) {
  await data.connections.create("t1", {
    id,
    name: options.name ?? id,
    strategy: options.strategy ?? "samlp",
    options: {},
  });
  await data.scimConfigurations!.create("t1", {
    connection_id: id,
    user_id_attribute: options.attribute ?? "externalId",
    mapping: [],
  });
}

async function user(
  { data }: Server,
  user_id: string,
  name: string,
  tenant = "t1",
) {
  await data.users.create(tenant, {
    user_id,
    provider: user_id.split("|")[0]!,
    connection: name,
    email_verified: true,
    is_social: false,
  });
}

async function attributes({ db }: Server): Promise<Record<string, string>> {
  const rows = await db
    .selectFrom("scim_configurations")
    .select(["connection_id", "user_id_attribute"])
    .execute();
  return Object.fromEntries(
    rows.map((row) => [row.connection_id, row.user_id_attribute]),
  );
}

describe("scim_saml_user_id_attribute migration", () => {
  it("moves only SAML configurations without users to userName", async () => {
    const server = await setup();
    await connection(server, "empty");
    await connection(server, "oidc-empty", { strategy: "oidc" });
    await connection(server, "explicit", { attribute: "name.givenName" });
    // Provisioned without an externalId, so scim_external_ids has no row.
    await connection(server, "provisioned");
    await user(server, "samlp|5f7c8ec7c33c6c004bbafe82", "provisioned");
    await connection(server, "logged-in");
    await user(server, "samlp|logged-in|alice@example.com", "logged-in");
    // Renamed since: the users still carry the old name.
    await connection(server, "renamed", { name: "new-name" });
    await user(server, "samlp|5f7c8ec7c33c6c004bbafe83", "old-name");
    await server.data.scimExternalIds!.create("t1", {
      connection_id: "renamed",
      external_id: "ext",
      user_id: "samlp|5f7c8ec7c33c6c004bbafe83",
    });
    // Same connection name in another tenant.
    await connection(server, "neighbour");
    await user(server, "samlp|neighbour|bob", "neighbour", "t2");

    const expected = {
      empty: "userName",
      neighbour: "userName",
      "oidc-empty": "externalId",
      explicit: "name.givenName",
      provisioned: "externalId",
      "logged-in": "externalId",
      renamed: "externalId",
    };
    await up(server.db);
    expect(await attributes(server)).toEqual(expected);

    // Safe to run again.
    await up(server.db);
    expect(await attributes(server)).toEqual(expected);
  });

  it("never reads the users table without a SAML SCIM configuration", async () => {
    // Compiler-only MySQL: every query answers no rows, as on an install that
    // doesn't use SCIM.
    const queries: string[] = [];
    const db = new Kysely<Database>({
      dialect: {
        createAdapter: () => new MysqlAdapter(),
        createDriver: () => new DummyDriver(),
        createIntrospector: (k) => new MysqlIntrospector(k),
        createQueryCompiler: () => new MysqlQueryCompiler(),
      },
      log: (event) => queries.push(event.query.sql),
    });
    await up(db);

    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("from `scim_configurations`");
    expect(queries[0]).not.toContain("`users`");
  });
});

describe("users.create conflicts", () => {
  it("answers 409 for an existing user_id", async () => {
    const server = await setup();
    await user(server, "samlp|corp|alice", "corp");
    // No email or username, so only the primary key can conflict.
    await expect(
      user(server, "samlp|corp|alice", "other"),
    ).rejects.toMatchObject({ status: 409 });
    // Ids are unique per tenant.
    await user(server, "samlp|corp|alice", "corp", "t2");
  });
});
