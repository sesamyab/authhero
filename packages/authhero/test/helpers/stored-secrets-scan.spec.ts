import { beforeEach, describe, expect, it } from "vitest";
import { createErasureStorage } from "../../../drizzle/src/adapters/erasureStorage";
import {
  reencryptStoredSecrets,
  scanStoredSecrets,
} from "../../src/helpers/stored-secrets";
import { createTenantKeyEncryptionKeys } from "../../src/helpers/tenant-key-encryption-keys";
import { createUserDataEncryption } from "../../src/helpers/user-data-encryption";
import {
  encryptFieldWithRing,
  type KeyRing,
} from "../../src/utils/field-encryption";
import {
  b64Key,
  CONTROL_PLANE,
  createTenants,
  dump,
  makeRing,
  NEW_KEY,
  openDatabase,
  OWNERS,
  saveSecrets,
  TENANT,
  worker,
  type TestDatabase,
} from "../fixtures-stored-secrets";

describe("scanStoredSecrets", () => {
  let db: TestDatabase;
  let ring: KeyRing;
  const options = () => ({
    database: db.database,
    ring,
    keyId: NEW_KEY,
    ...OWNERS,
  });
  const scan = async () => {
    const before = dump(db);
    const result = await scanStoredSecrets(options());
    expect(dump(db)).toEqual(before);
    expect(JSON.stringify(result)).not.toMatch(/SECRET|enc:v1/);
    return result;
  };
  const set = (sql: string, ...values: string[]) =>
    expect(db.sqlite.prepare(sql).run(...values).changes).toBe(1);

  /** Everything is under the new key. */
  beforeEach(async () => {
    db = openDatabase();
    ring = await makeRing();
    await createTenants(db.data);
    for (const id of [CONTROL_PLANE, TENANT]) {
      await saveSecrets(worker(db.data, ring, true), id);
    }
  });

  it("says yes when everything is under the new key", async () => {
    expect(await scan()).toMatchObject({ canRemoveOldKeys: true, reasons: [] });
  });

  it("does not need the old key for plaintext", async () => {
    set(
      `UPDATE clients SET client_secret = 'plain' WHERE client_id = ?`,
      `${TENANT}-client`,
    );
    const result = await scan();
    expect(result.canRemoveOldKeys).toBe(true);
    expect(result.columns[0]?.plaintextSecrets).toBe(1);
  });

  it.each([
    ["the default key", undefined, "(untagged)"],
    ["the control plane's key", "cp", "cp"],
  ])("says no for one value under %s", async (_, keyId, label) => {
    const value = await encryptFieldWithRing("SECRET", ring, keyId);
    set(
      `UPDATE clients SET client_secret = ? WHERE client_id = ?`,
      value,
      `${CONTROL_PLANE}-client`,
    );
    const result = await scan();
    expect(result.canRemoveOldKeys).toBe(false);
    expect(result.reasons).toEqual([
      `clients.client_secret: 1 secret(s) under key ${label}`,
      "clients.client_secret: 1 row(s) with a value under another key",
    ]);
  });

  it("says no for an unknown key id, a value that is broken, and broken JSON", async () => {
    const opened = await encryptFieldWithRing("SECRET", ring, NEW_KEY);
    set(
      `UPDATE clients SET client_secret = ? WHERE client_id = ?`,
      opened.replace(NEW_KEY, "lost"),
      `${TENANT}-client`,
    );
    set(
      `UPDATE authentication_methods SET totp_secret = ? WHERE tenant_id = ?`,
      `${opened.slice(0, -6)}AAAAAA`,
      TENANT,
    );
    set(`UPDATE hook_code SET secrets = '{"KEY":' WHERE tenant_id = ?`, TENANT);
    const result = await scan();
    expect(result.canRemoveOldKeys).toBe(false);
    expect(result.problems.map(({ table }) => table)).toEqual([
      "clients",
      "authentication_methods",
      "hook_code",
    ]);
    expect(result.reasons).toContain(
      "clients.client_secret: 1 secret(s) under key lost",
    );
  });

  it("doesn't show a key id that could be a piece of a value", async () => {
    set(
      `UPDATE clients SET client_secret = ? WHERE client_id = ?`,
      `enc:v1:${"SECRET".repeat(8)}:x`,
      `${TENANT}-client`,
    );
    expect((await scan()).canRemoveOldKeys).toBe(false);
  });

  it("says no for an encrypted value inside another one", async () => {
    const inner = await encryptFieldWithRing("SECRET", ring);
    set(
      `UPDATE clients SET client_secret = ? WHERE client_id = ?`,
      await encryptFieldWithRing(inner, ring, NEW_KEY),
      `${TENANT}-client`,
    );
    const result = await scan();
    expect(result.canRemoveOldKeys).toBe(false);
    expect(result.problems[0]?.problem).toBe("unexpected");
  });

  it("says no for encrypted values in columns and tables it doesn't cover", async () => {
    const value = await encryptFieldWithRing("SECRET", ring, NEW_KEY);
    db.sqlite.exec(`CREATE TABLE "host's ""own""" (id TEXT, token TEXT)`);
    set(`INSERT INTO "host's ""own""" VALUES ('1', ?)`, value);
    set(
      `INSERT INTO outbox_events (id, tenant_id, event_type, log_type, aggregate_type, aggregate_id, payload, created_at) VALUES ('1', ?, 'x', 'x', 'x', 'x', ?, 'x')`,
      TENANT,
      JSON.stringify({ target: { after: { client_secret: value } } }),
    );
    const result = await scan();
    expect(result.canRemoveOldKeys).toBe(false);
    expect(result.reasons).toEqual([
      `host's "own".token: 1 row(s) with an encrypted value in a column that is not covered`,
      "outbox_events.payload: 1 row(s) with an encrypted value in a column that is not covered",
    ]);
  });

  it("says no when a table can't be read", async () => {
    db.hooks.before = (statements) => {
      if (statements.some(({ sql }) => sql.includes(`FROM "sessions"`))) {
        throw new Error("timeout");
      }
    };
    expect((await scan()).reasons).toEqual([
      "sessions: the table could not be read",
    ]);
  });

  it("reads a large table in pages, and every row of it", async () => {
    const value = await encryptFieldWithRing("SECRET", ring);
    // A rowid beyond what a number holds, and gaps between the others.
    db.sqlite.exec(`CREATE TABLE big (rowid TEXT, note TEXT)`);
    const insert = db.sqlite.prepare(
      `INSERT INTO big (_rowid_, note) VALUES (CAST(? AS INTEGER), ?)`,
    );
    db.sqlite.transaction(() => {
      for (let i = 1; i < 4000; i++) insert.run(String(i * 3), "x");
      insert.run("9007199254740993", value);
      insert.run("9007199254740995", value);
    })();
    db.calls.length = 0;
    const result = await scan();
    expect(result.reasons).toEqual([
      "big.note: 2 row(s) with an encrypted value in a column that is not covered",
    ]);
    const pages = db.calls.filter(([call]) => call?.sql.includes(`"big"`));
    // Its columns, then 2000, 2000 and 1.
    expect(pages.slice(-3).map(([call]) => call?.params)).toEqual([
      [],
      ["6000"],
      ["9007199254740993"],
    ]);
  });

  it("says no when a table is rebuilt behind it", async () => {
    // Rows 1001 to 4000. The rebuilt table has them as 1 to 3000.
    db.sqlite.exec(`
      CREATE TABLE "big" (note TEXT);
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4000)
        INSERT INTO big SELECT 'x' FROM n;
      DELETE FROM big WHERE rowid <= 1000;
      UPDATE big SET note = 'enc:v1:x' WHERE rowid = 3500;
    `);
    const definition = () =>
      db.all(`SELECT sql FROM sqlite_master WHERE name = 'big'`);
    const before = definition();
    db.hooks.before = (statements) => {
      // Before the second page.
      if (
        !statements.some(
          ({ sql, params }) =>
            sql.includes(`FROM "big"`) && params[0] === "3000",
        )
      ) {
        return;
      }
      db.hooks.before = undefined;
      db.sqlite.exec(`
        CREATE TABLE "new" (note TEXT);
        INSERT INTO new SELECT note FROM big;
        DROP TABLE big;
        ALTER TABLE new RENAME TO "big";
      `);
    };
    const result = await scanStoredSecrets(options());
    expect(db.hooks.before).toBeUndefined();
    expect(definition()).toEqual(before);
    // The value itself was missed.
    expect(result.reasons).toEqual([
      expect.stringContaining("the tables were changed during the scan"),
    ]);
    expect(result.canRemoveOldKeys).toBe(false);
    expect((await scan()).reasons).toEqual([
      "big.note: 1 row(s) with an encrypted value in a column that is not covered",
    ]);
  });

  it("says no when a column is added behind it", async () => {
    db.hooks.before = (statements) => {
      if (!statements.some(({ sql }) => sql.includes(`FROM "user_keys"`)))
        return;
      db.hooks.before = undefined;
      db.sqlite.exec(
        `ALTER TABLE sessions ADD COLUMN token TEXT DEFAULT 'enc:v1:x'`,
      );
    };
    const result = await scanStoredSecrets(options());
    expect(result.canRemoveOldKeys).toBe(false);
  });

  it("reads generated columns", async () => {
    db.sqlite.exec(`
      CREATE TABLE made (
        part TEXT,
        kept TEXT GENERATED ALWAYS AS ('enc:v1:cp:' || part) STORED,
        made TEXT GENERATED ALWAYS AS ('enc:v1:' || part) VIRTUAL
      );
      INSERT INTO made (part) VALUES ('x');
    `);
    expect((await scanStoredSecrets(options())).reasons).toEqual([
      "made.kept: 1 row(s) with an encrypted value in a column that is not covered",
      "made.made: 1 row(s) with an encrypted value in a column that is not covered",
    ]);
  });

  it("reads columns with the names that its own query uses", async () => {
    db.sqlite.exec(`
      CREATE TABLE names (v1 TEXT, id TEXT, c0 TEXT, total TEXT, "authhero rowid" TEXT);
      INSERT INTO names VALUES ('x', 'enc:v1:x', 'x', 'x', 'enc:v1:x');
    `);
    expect((await scanStoredSecrets(options())).reasons).toEqual([
      "names.id: 1 row(s) with an encrypted value in a column that is not covered",
      "names.authhero rowid: 1 row(s) with an encrypted value in a column that is not covered",
    ]);
  });

  it("reads a full-text table, which has hidden columns", async () => {
    db.sqlite.exec(`CREATE VIRTUAL TABLE search USING fts5(note)`);
    expect((await scan()).canRemoveOldKeys).toBe(true);
    db.sqlite.exec(`INSERT INTO search VALUES ('enc:v1:x')`);
    expect((await scanStoredSecrets(options())).reasons).toContain(
      "search.note: 1 row(s) with an encrypted value in a column that is not covered",
    );
  });

  it("reads a table without a rowid", async () => {
    db.sqlite.exec(
      `CREATE TABLE odd (id TEXT PRIMARY KEY, note TEXT) WITHOUT ROWID`,
    );
    set(`INSERT INTO odd VALUES ('1', 'enc:v1:x')`);
    expect((await scanStoredSecrets(options())).reasons).toEqual([
      "odd.note: 1 row(s) with an encrypted value in a column that is not covered",
    ]);
  });

  it("finds a value that is written back behind it", async () => {
    const old = await encryptFieldWithRing("SECRET", ring);
    db.hooks.before = (statements) => {
      // The clients have been read by now.
      if (
        !statements.some(({ sql }) =>
          sql.includes(`FROM "hook_code" WHERE "secrets" IS`),
        )
      ) {
        return;
      }
      db.hooks.before = undefined;
      set(
        `UPDATE clients SET client_secret = ? WHERE client_id = ?`,
        old,
        `${TENANT}-client`,
      );
    };
    const result = await scanStoredSecrets(options());
    expect(result.reasons).toEqual([
      "clients.client_secret: 1 row(s) with a value under another key",
    ]);
  });

  it("throws when a column with secrets is missing", async () => {
    db.sqlite.exec(`ALTER TABLE tenants RENAME COLUMN mfa TO mfa_old`);
    await expect(scanStoredSecrets(options())).rejects.toThrow(
      "tenants.mfa is missing",
    );
  });

  it("says no while there are user keys, which break without the old key", async () => {
    const storage = createErasureStorage(db.db);
    const old = createUserDataEncryption(
      storage,
      await createTenantKeyEncryptionKeys(b64Key(1)),
    );
    const now = new Date().toISOString();
    set(`INSERT INTO tenant_generations VALUES (?, 1, ?)`, TENANT, now);
    set(
      `INSERT INTO user_subjects (tenant_id, subject_id, user_id, created_at, updated_at) VALUES (?, 'sub_a', 'auth0|user', ?, ?)`,
      TENANT,
      now,
      now,
    );
    const context = {
      tenant_id: TENANT,
      subject_id: "sub_a",
      purpose: "audit",
    };
    const sealed = await old.seal(context, new TextEncoder().encode("SECRET"), {
      auth_generation: 1,
      traffic_generation: 1,
    });
    if (sealed.outcome !== "sealed") throw new Error(sealed.outcome);

    // The tool doesn't touch them, so the old key still opens them.
    await reencryptStoredSecrets({ ...options(), write: true });
    expect(await old.open(context, sealed.sealed)).toMatchObject({
      outcome: "opened",
    });
    // The new ENCRYPTION_KEY alone doesn't. With the old one as `previous`, it does.
    const open = async (previous: string[]) =>
      createUserDataEncryption(
        storage,
        await createTenantKeyEncryptionKeys(b64Key(4), previous),
      ).open(context, sealed.sealed);
    expect(await open([])).toMatchObject({ outcome: "kek_unavailable" });
    expect(await open([b64Key(1)])).toMatchObject({ outcome: "opened" });

    const result = await scan();
    expect(result.canRemoveOldKeys).toBe(false);
    expect(result.reasons).toEqual([
      expect.stringMatching(/^user_keys: 1 user key/),
    ]);
  });
});
