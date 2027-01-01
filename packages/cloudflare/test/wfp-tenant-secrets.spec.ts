import { beforeEach, describe, expect, it } from "vitest";
import { Kysely, SqliteDialect } from "kysely";
import SQLite from "better-sqlite3";
import createAdapters, {
  Database,
  migrateToLatest,
} from "@authhero/kysely-adapter";
import type { DataAdapters } from "@authhero/adapter-interfaces";
import {
  createEncryptedDataAdapterWithKeyRing,
  ensureSigningKey,
  loadEncryptionKey,
  parseKeyId,
  type SecretsDatabase,
} from "authhero";
import {
  createD1HttpSecretsDatabase,
  createD1SecretsDatabase,
  createWfpTenantApp,
  runTenantSecretsCommand,
  tenantSecretsOptions,
  type D1SecretsBinding,
  type TenantSecretsSource,
} from "../src/wfp";

const CP = "control_plane";
const b64Key = (seed: number) => Buffer.alloc(32, seed).toString("base64");
const env = {
  ENCRYPTION_KEY: b64Key(1),
  CONTROL_PLANE_ENCRYPTION_KEY: b64Key(2),
  CONTROL_PLANE_TENANT_ID: CP,
};
const encryptionKeys = { keys: { "t-v1": b64Key(3) }, writeKeyId: "t-v1" };

let schema: Promise<Buffer> | undefined;
async function migratedSchema() {
  const sqlite = new SQLite(":memory:");
  await migrateToLatest(
    new Kysely<Database>({ dialect: new SqliteDialect({ database: sqlite }) }),
    false,
  );
  return sqlite.serialize();
}

type Row = Record<string, unknown>;

/** A D1 binding on SQLite. */
function d1Binding(sqlite: SQLite.Database): D1SecretsBinding {
  const queries = new WeakMap<object, () => Row[]>();
  const statement = (sql: string, values: unknown[]) => {
    const prepared = {
      bind: (...next: unknown[]) => statement(sql, next),
    };
    queries.set(prepared, () =>
      sqlite.prepare<unknown[], Row>(sql).all(...values),
    );
    return prepared;
  };
  return {
    prepare: (sql) => statement(sql, []),
    batch: async (statements) =>
      sqlite.transaction(() =>
        statements.map((item) => ({ results: queries.get(item)?.() })),
      )(),
  };
}

describe("runTenantSecretsCommand", () => {
  let sqlite: SQLite.Database;
  let data: DataAdapters;
  let lines: string[];

  const run = (args: string[], source: Partial<TenantSecretsSource> = {}) => {
    lines = [];
    return runTenantSecretsCommand({
      tenantId: "acme",
      database: createD1SecretsDatabase(d1Binding(sqlite)),
      env,
      encryptionKeys,
      args,
      print: (line) => lines.push(line),
      ...source,
    });
  };
  const storedKeys = () =>
    sqlite
      .prepare<[], { s: string }>(
        `SELECT client_secret AS s FROM clients ORDER BY client_id`,
      )
      .all()
      .map(({ s }) => parseKeyId(s));

  beforeEach(async () => {
    sqlite = new SQLite(await (schema ??= migratedSchema()));
    sqlite.pragma("foreign_keys = ON");
    data = createAdapters(
      new Kysely<Database>({
        dialect: new SqliteDialect({ database: sqlite }),
      }),
    );
    const ring = {
      default: await loadEncryptionKey(b64Key(1)),
      keys: {
        cp: await loadEncryptionKey(b64Key(2)),
        "t-v1": await loadEncryptionKey(b64Key(3)),
      },
    };
    for (const [id, tenantId, keyId] of [
      ["inherited", CP, "cp"],
      ["old", "acme", undefined],
      ["new", "acme", "t-v1"],
    ] as const) {
      if (!(await data.tenants.get(tenantId))) {
        await data.tenants.create({
          id: tenantId,
          friendly_name: tenantId,
          audience: "https://example.com",
          sender_email: "login@example.com",
          sender_name: "Sender",
        });
      }
      await createEncryptedDataAdapterWithKeyRing(data, ring, {
        resolveEncryptKeyId: () => keyId,
      }).clients.create(tenantId, {
        client_id: id,
        name: id,
        client_secret: `SECRET-${id}`,
      });
    }
  });

  it("goes from a dry run to a write to a scan that says yes", async () => {
    expect(await run([])).toBe(0);
    expect(lines).toContain("Dry run. Nothing is written.");
    expect(lines).toContain("Rows to write: 2");
    expect(storedKeys()).toEqual(["cp", "t-v1", undefined]);

    expect(await run(["--scan"])).toBe(2);
    expect(lines.at(-1)).toBe("NO: the old keys can't be removed.");

    expect(await run(["--write"])).toBe(0);
    expect(lines).toContain("Rows written: 2");
    expect(storedKeys()).toEqual(["t-v1", "t-v1", "t-v1"]);

    expect(await run(["--scan"])).toBe(0);
    expect(lines.at(-2)).toMatch(/^YES, on one condition/);
    expect(lines.at(-1)).toContain(
      "the Worker itself already writes with t-v1",
    );
    expect(lines.join("\n")).not.toMatch(/SECRET|enc:v1/);
  });

  it("leaves a database that the Worker reads without the old keys", async () => {
    await run(["--write"]);
    await ensureSigningKey(data.keys);
    const app = createWfpTenantApp({
      createDataAdapter: () => data,
      encryptionKeys: () => encryptionKeys,
    });
    const login = (secret: string) =>
      app.fetch(
        new Request("https://acme.example.com/oauth/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            grant_type: "client_credentials",
            client_id: "old",
            client_secret: secret,
            audience: "https://example.com",
          }),
        }),
        {
          AUTH_DB: {},
          ENCRYPTION_KEY: b64Key(4),
          ISSUER: "https://acme.example.com/",
          CONTROL_PLANE_TENANT_ID: CP,
          CONTROL_PLANE_ISSUER: "https://controlplane.example.com/",
        },
        { waitUntil() {}, passThroughOnException() {}, props: {} },
      );
    // Only the secret that was saved logs in, so the stored one was opened.
    expect((await login("SECRET-old")).status).toBe(200);
    expect((await login("wrong")).status).toBe(403);
  });

  it("stops on arguments and keys that don't fit", async () => {
    expect(await run(["--wrte"])).toBe(1);
    expect(await run(["--scan", "--write"])).toBe(1);
    expect(
      await run(["--write"], { encryptionKeys: { keys: encryptionKeys.keys } }),
    ).toBe(1);
    expect(lines.join()).toContain("writeKeyId");
    expect(
      await run(["--scan"], {
        encryptionKeys: { ...encryptionKeys, keys: { "t-v1": "SECRET" } },
      }),
    ).toBe(1);
    expect(lines.at(-1)).toBe("NO: the old keys can't be removed.");
    expect(lines.join()).not.toContain("SECRET");
    expect(storedKeys()).toEqual(["cp", "t-v1", undefined]);
  });

  it("doesn't print what a driver throws", async () => {
    const database: SecretsDatabase = {
      batch: async () => {
        throw new Error("SECRET in a statement");
      },
    };
    expect(await run(["--scan"], { database })).toBe(1);
    expect(lines.join()).not.toContain("SECRET");
    expect(lines.at(-1)).toMatch(/^NO/);
  });

  describe("over the D1 HTTP API", () => {
    const requests: { url: string; body: string }[] = [];
    const database = (respond?: () => Response) =>
      createD1HttpSecretsDatabase({
        accountId: "account",
        databaseId: "database",
        apiToken: "token",
        fetch: async (input, init) => {
          const body = String(init?.body);
          requests.push({ url: String(input), body });
          if (respond) return respond();
          const { batch } = JSON.parse(body);
          const result = batch.map(
            ({ sql, params }: { sql: string; params: string[] }) => ({
              success: true,
              results: sqlite.prepare(sql).all(...params),
            }),
          );
          return Response.json({ success: true, errors: [], result });
        },
      });

    it("writes, and never sends a key or an opened secret", async () => {
      requests.length = 0;
      expect(await run(["--write"], { database: database() })).toBe(0);
      expect(await run(["--scan"], { database: database() })).toBe(0);
      expect(storedKeys()).toEqual(["t-v1", "t-v1", "t-v1"]);
      expect(requests[0]?.url).toBe(
        "https://api.cloudflare.com/client/v4/accounts/account/d1/database/database/query",
      );
      const sent = JSON.stringify(requests);
      expect(sent).not.toContain("SECRET");
      for (const seed of [1, 2, 3]) expect(sent).not.toContain(b64Key(seed));
    });

    it.each([
      ["an error", () => Response.json({ success: false }, { status: 400 })],
      ["a page that isn't JSON", () => new Response("<html>")],
      ["too few results", () => Response.json({ success: true, result: [] })],
      [
        "a failed statement",
        () => Response.json({ success: true, result: [{ success: false }] }),
      ],
    ])("stops on %s", async (_, respond) => {
      expect(await run(["--scan"], { database: database(respond) })).toBe(1);
      expect(lines.at(-1)).toMatch(/^NO/);
    });
  });

  it("uses the key ring of the Worker", async () => {
    const options = await tenantSecretsOptions({
      tenantId: "acme",
      database: createD1SecretsDatabase(d1Binding(sqlite)),
      env,
      encryptionKeys,
    });
    expect(options).toMatchObject({ keyId: "t-v1", inheritedFrom: [CP] });
    expect(Object.keys(options.ring.keys ?? {})).toEqual(["cp", "t-v1"]);
  });
});
