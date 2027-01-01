import { beforeEach, describe, expect, it } from "vitest";
import {
  reencryptStoredSecrets,
  scanStoredSecrets,
  type ReencryptStoredSecretsOptions,
} from "../../src/helpers/stored-secrets";
import {
  encryptFieldWithRing,
  parseKeyId,
  type KeyRing,
} from "../../src/utils/field-encryption";
import {
  ciphertexts,
  CONTROL_PLANE,
  createTenants,
  dump,
  makeRing,
  NEW_KEY,
  openDatabase,
  OWNERS,
  saveSecrets,
  SECRETS_PER_TENANT,
  TENANT,
  worker,
  type TestDatabase,
} from "../fixtures-stored-secrets";

describe("reencryptStoredSecrets", () => {
  let db: TestDatabase;
  let ring: KeyRing;
  const run = (options: Partial<ReencryptStoredSecretsOptions> = {}) =>
    reencryptStoredSecrets({
      database: db.database,
      ring,
      keyId: NEW_KEY,
      ...OWNERS,
      ...options,
    });
  const scan = () =>
    scanStoredSecrets({
      database: db.database,
      ring,
      keyId: NEW_KEY,
      ...OWNERS,
    });
  const updates = () =>
    db.calls.filter((call) => call.some(({ sql }) => sql.startsWith("UPDATE")));
  const saveClient = (id: string, writeNew = false) =>
    worker(db.data, ring, writeNew).clients.create(TENANT, {
      client_id: id,
      name: id,
      client_secret: `SECRET-${id}`,
    });
  const storedClient = (id: string) =>
    String(
      db.all(
        `SELECT client_secret AS s FROM clients WHERE client_id = ?`,
        id,
      )[0]?.s,
    );

  beforeEach(async () => {
    db = openDatabase();
    ring = await makeRing();
    await createTenants(db.data);
    // What the Worker saved before it wrote with the new key, and what it
    // inherited: under the default key and under `cp`.
    for (const id of [CONTROL_PLANE, TENANT]) {
      await saveSecrets(worker(db.data, ring, false), id);
    }
    await saveClient("new", true);
  });

  it("reports in a dry run and writes nothing", async () => {
    const before = dump(db);
    const result = await run();

    expect(result).toMatchObject({ ok: true, write: false, problems: [] });
    expect(dump(db)).toEqual(before);
    expect(updates()).toEqual([]);
    const total: Record<string, number> = {};
    for (const { secretsByKey } of result.columns) {
      for (const [key, count] of Object.entries(secretsByKey)) {
        total[key] = (total[key] ?? 0) + count;
      }
    }
    expect(total).toEqual({
      cp: SECRETS_PER_TENANT,
      "(untagged)": SECRETS_PER_TENANT,
      [NEW_KEY]: 1,
    });
    expect(JSON.stringify(result)).not.toMatch(/SECRET|enc:v1/);
  });

  it("writes every secret under the new key, and changes nothing else", async () => {
    const before = dump(db);
    const result = await run({ write: true });

    expect(result.ok).toBe(true);
    const after = dump(db);
    const values = ciphertexts(after);
    expect(values).toHaveLength(2 * SECRETS_PER_TENANT + 1);
    expect(new Set(values.map(parseKeyId))).toEqual(new Set([NEW_KEY]));
    // Also `updated_at`, the outbox and the logs.
    const blank = (value: unknown) =>
      JSON.stringify(value).replaceAll(/enc:v1:[A-Za-z0-9_:=-]+/g, "x");
    expect(blank(after)).toBe(blank(before));

    // A Worker that only has the new key reads them.
    const onlyNew = await makeRing();
    const later = worker(
      db.data,
      {
        default: onlyNew.keys![NEW_KEY]!,
        keys: { [NEW_KEY]: onlyNew.keys![NEW_KEY]! },
      },
      true,
    );
    for (const id of [CONTROL_PLANE, TENANT]) {
      const connection = await later.connections.get(id, `${id}-connection`);
      expect(connection?.options).toMatchObject({
        client_secret: `SECRET-${id}-connection`,
        admin_refresh_token: `SECRET-${id}-refresh`,
        configuration: { client_secret: `SECRET-${id}-nested` },
      });
      const tenant = await later.tenants.get(id);
      expect(tenant?.mfa?.twilio?.auth_token).toBe(`SECRET-${id}-twilio`);
      const { actions } = await later.actions.list(id);
      expect(actions[0]?.secrets?.[0]?.value).toBe(`SECRET-${id}-action`);
    }
    expect((await scan()).canRemoveOldKeys).toBe(true);
  });

  it("does nothing the second time", async () => {
    await run({ write: true });
    const before = dump(db);
    db.calls.length = 0;
    const again = await run({ write: true });
    expect(again.ok).toBe(true);
    expect(again.columns.every((column) => column.rowsToWrite === 0)).toBe(
      true,
    );
    expect(updates()).toEqual([]);
    expect(dump(db)).toEqual(before);
  });

  it("never overwrites a row that is saved between the read and the write", async () => {
    db.hooks.before = (statements) => {
      if (!statements.some(({ sql }) => sql.startsWith(`UPDATE "clients"`))) {
        return;
      }
      db.hooks.before = undefined;
      db.sqlite
        .prepare(`UPDATE clients SET client_secret = ? WHERE client_id = ?`)
        .run("saved-meanwhile", `${TENANT}-client`);
    };
    const result = await run({ write: true });

    expect(storedClient(`${TENANT}-client`)).toBe("saved-meanwhile");
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual([
      {
        table: "clients",
        column: "client_secret",
        row: [TENANT, `${TENANT}-client`],
        problem: "changed",
      },
    ]);
    // The other client in the same batch was written.
    expect(parseKeyId(storedClient(`${CONTROL_PLANE}-client`))).toBe(NEW_KEY);
    expect((await run({ write: true })).ok).toBe(true);
  });

  it("does not bring back a row that is deleted during the run", async () => {
    db.hooks.before = (statements) => {
      if (!statements.some(({ sql }) => sql.startsWith(`UPDATE "clients"`))) {
        return;
      }
      db.sqlite
        .prepare(`DELETE FROM clients WHERE client_id = ?`)
        .run(`${TENANT}-client`);
    };
    await run({ write: true });
    expect(await db.data.clients.get(TENANT, `${TENANT}-client`)).toBeNull();
  });

  it("can stop halfway and start again", async () => {
    for (let i = 0; i < 7; i++) await saveClient(`c${i}`);
    let writes = 0;
    db.hooks.before = (statements) => {
      const isWrite = statements.some(({ sql }) => sql.startsWith("UPDATE"));
      if (isWrite && ++writes === 3) throw new Error("connection lost");
    };
    await expect(run({ write: true, batchSize: 2 })).rejects.toThrow(
      "connection lost",
    );
    db.hooks.before = undefined;
    expect((await scan()).canRemoveOldKeys).toBe(false);

    const rest = await run({ write: true, batchSize: 2 });
    expect(rest.ok).toBe(true);
    // Two batches of the first run are not written again.
    expect(rest.columns[0]?.secretsByKey[NEW_KEY]).toBeGreaterThanOrEqual(4);
    expect((await scan()).canRemoveOldKeys).toBe(true);
  });

  it("continues where a limited run stopped, and ends", async () => {
    for (let i = 0; i < 7; i++) await saveClient(`c${i}`);
    let next: ReencryptStoredSecretsOptions["resumeFrom"];
    let parts = 0;
    let written = 0;
    do {
      db.calls.length = 0;
      const part = await run({
        write: true,
        batchSize: 2,
        maxCalls: 10,
        resumeFrom: next,
      });
      expect(db.calls.length).toBeLessThanOrEqual(10);
      expect(part.ok).toBe(!part.next);
      for (const column of part.columns) written += column.rowsWritten;
      next = part.next && JSON.parse(JSON.stringify(part.next));
      parts++;
    } while (next && parts < 50);
    expect(next).toBeUndefined();
    expect(parts).toBeGreaterThan(2);
    // Nine rows per tenant and the seven clients.
    expect(written).toBe(25);
    expect((await scan()).canRemoveOldKeys).toBe(true);
  });

  it.each([1, 2, 5, 10, 11, 100])(
    "reads every row once in batches of %i",
    async (batchSize) => {
      // Ten clients in total: exactly one, two, five and ten pages too.
      for (let i = 0; i < 7; i++) await saveClient(`c${i}`);
      const result = await run({ write: true, batchSize });
      expect(result.columns[0]).toMatchObject({
        table: "clients",
        rows: 10,
        rowsWritten: 9,
      });
      for (const call of db.calls) {
        if (call.some(({ sql }) => sql.startsWith("UPDATE"))) {
          expect(call.length).toBeLessThanOrEqual(batchSize);
        }
      }
      expect((await scan()).canRemoveOldKeys).toBe(true);
    },
  );

  it("leaves plaintext alone, unless asked to encrypt it", async () => {
    await db.data.clients.create(TENANT, {
      client_id: "plain",
      name: "plain",
      client_secret: "SECRET-plain",
    });
    const first = await run({ write: true });
    expect(first.ok).toBe(true);
    expect(first.columns[0]?.plaintextSecrets).toBe(1);
    expect(storedClient("plain")).toBe("SECRET-plain");

    await run({ write: true, encryptPlaintext: true });
    expect(parseKeyId(storedClient("plain"))).toBe(NEW_KEY);
    const client = await worker(db.data, ring, true).clients.get(
      TENANT,
      "plain",
    );
    expect(client?.client_secret).toBe("SECRET-plain");
  });

  it("leaves a plaintext that decryption would change", async () => {
    await db.data.clients.create(TENANT, {
      client_id: "bom",
      name: "bom",
      client_secret: "\uFEFFSECRET",
    });
    const result = await run({ write: true, encryptPlaintext: true });
    expect(result.problems).toMatchObject([
      { row: [TENANT, "bom"], problem: "not_rewritable" },
    ]);
    expect(storedClient("bom")).toBe("\uFEFFSECRET");
  });

  it.each(["constructor", "__proto__"])("counts a key named %s", async (id) => {
    const value = await encryptFieldWithRing("SECRET", ring);
    db.sqlite
      .prepare(`UPDATE clients SET client_secret = ? WHERE client_id = 'new'`)
      .run(value.replace("enc:v1:", `enc:v1:${id}:`));
    const counts = (await run()).columns[0]?.secretsByKey ?? {};
    expect(Object.entries(counts)).toContainEqual([id, 1]);
  });

  it("leaves rows that the old key doesn't open, and handles the others", async () => {
    const wrongOld = { ...ring, default: (await makeRing(9)).keys![NEW_KEY]! };
    const before = storedClient(`${TENANT}-client`);
    const result = await run({ write: true, ring: wrongOld });

    expect(result.ok).toBe(false);
    expect(result.problems).toHaveLength(9);
    expect(result.problems.every((p) => p.problem === "unreadable")).toBe(true);
    expect(storedClient(`${TENANT}-client`)).toBe(before);
    expect(parseKeyId(storedClient(`${CONTROL_PLANE}-client`))).toBe(NEW_KEY);
  });

  it("refuses to write with a new key that the Worker doesn't have", async () => {
    const before = dump(db);
    await expect(run({ write: true, ring: await makeRing(9) })).rejects.toThrow(
      "Nothing in this database can be opened",
    );

    // Nor before the Worker has written with it at all.
    db.sqlite.exec(`DELETE FROM clients WHERE client_id = 'new'`);
    await expect(run({ write: true })).rejects.toThrow("Nothing in this");
    expect((await run()).ok).toBe(true);
    expect(before.clients).toHaveLength(3);
    expect(updates()).toEqual([]);
  });

  describe("with a value under a retired key that had the id of the new key", () => {
    const retired = async () =>
      encryptFieldWithRing("SECRET", await makeRing(9), NEW_KEY);
    const setClient = (id: string, value: string) =>
      db.sqlite
        .prepare(`UPDATE clients SET client_secret = ? WHERE client_id = ?`)
        .run(value, id);

    // First, where a sample finds it, and behind more rows than a sample has.
    it.each(["0-stray", "stray"])("refuses to write (%s)", async (id) => {
      if (id === "0-stray") await saveClient(id, true);
      for (let i = 0; i < 30; i++) await saveClient(`c${i}`, true);
      if (id === "stray") await saveClient(id, true);
      setClient(id, await retired());
      const before = dump(db);

      await expect(run({ write: true })).rejects.toThrow(
        `in 1 row(s) of one page: ["${TENANT}","${id}"]`,
      );
      // Nor with the retired key, which opens the stray row.
      await expect(
        run({ write: true, ring: await makeRing(9), batchSize: 10 }),
      ).rejects.toThrow(
        id === "0-stray" ? "this key doesn't open" : "Nothing in this database",
      );
      expect(updates()).toEqual([]);
      expect(dump(db)).toEqual(before);

      const dry = await run();
      expect(dry.problems).toMatchObject([
        { row: [TENANT, id], problem: "unreadable" },
      ]);
    });

    it("finds it in the last column too, before the first write", async () => {
      db.sqlite
        .prepare(`UPDATE hook_code SET secrets = ? WHERE tenant_id = ?`)
        .run(JSON.stringify({ KEY: await retired() }), TENANT);
      await expect(run({ write: true })).rejects.toThrow("hook_code.secrets");
      expect(updates()).toEqual([]);
    });

    it("finds it when JSON spells the key id with an escape", async () => {
      const value = (await retired()).replace("t-v1", "t\\u002dv1");
      db.sqlite
        .prepare(`UPDATE hook_code SET secrets = ? WHERE tenant_id = ?`)
        .run(`{"KEY":"${value}"}`, TENANT);
      await expect(run({ write: true })).rejects.toThrow("hook_code.secrets");
      expect(updates()).toEqual([]);
    });

    it("stops before the page where one turns up during the run", async () => {
      const value = await retired();
      const action = db.all(
        `SELECT id FROM hook_code WHERE tenant_id = ?`,
        TENANT,
      );
      db.hooks.before = (statements) => {
        if (!statements.some(({ sql }) => sql.startsWith(`UPDATE "clients"`))) {
          return;
        }
        db.hooks.before = undefined;
        db.sqlite
          .prepare(`UPDATE hook_code SET secrets = ? WHERE id = ?`)
          .run(JSON.stringify({ KEY: value }), String(action[0]?.id));
      };
      await expect(run({ write: true })).rejects.toThrow("hook_code.secrets");
      expect(
        updates()
          .flat()
          .some(({ sql }) => sql.includes("hook_code")),
      ).toBe(false);
    });

    it("checks all of them in a limited run before it writes", async () => {
      for (let i = 0; i < 30; i++) await saveClient(`c${i}`, true);
      await saveClient("stray", true);
      setClient("stray", await retired());
      const limits = { write: true, batchSize: 2, maxCalls: 10 };
      const first = await run(limits);
      expect(first).toMatchObject({ ok: false, next: { phase: "check" } });
      const parts = async () => {
        let next = first.next;
        while (next) next = (await run({ ...limits, resumeFrom: next })).next;
      };
      await expect(parts()).rejects.toThrow("this key doesn't open");
      expect(updates()).toEqual([]);
    });
  });

  it("carries rows that were left out over to the last part", async () => {
    await saveClient("0-broken");
    db.sqlite.exec(
      `UPDATE clients SET client_secret = 'enc:v1:lost:x' WHERE client_id = '0-broken'`,
    );
    const limits = { write: true, batchSize: 2, maxCalls: 10 };
    let part = await run(limits);
    let parts = 1;
    for (; part.next; parts++) {
      expect(part.ok).toBe(false);
      part = await run({ ...limits, resumeFrom: part.next });
    }
    expect(parts).toBeGreaterThan(2);
    expect(part.problems).toEqual([]);
    expect(part.ok).toBe(false);
  });

  it("doesn't take a cursor of a run with other options", async () => {
    const limits = { batchSize: 2, maxCalls: 10 };
    for (let i = 0; i < 20; i++) await saveClient(`c${i}`);
    const dry = (await run(limits)).next!;
    const check = (await run({ ...limits, write: true })).next!;
    const written = (await run({ ...limits, maxCalls: 18, write: true })).next!;
    expect([dry, check, written].map(({ phase }) => phase)).toEqual([
      "rows",
      "check",
      "rows",
    ]);
    db.calls.length = 0;
    const before = dump(db);

    const refused: Partial<ReencryptStoredSecretsOptions>[] = [
      { write: true, resumeFrom: dry },
      { resumeFrom: check },
      { resumeFrom: written },
      { encryptPlaintext: true, resumeFrom: dry },
      { tenantId: CONTROL_PLANE, inheritedFrom: [TENANT], resumeFrom: dry },
      {
        keyId: "other",
        ring: {
          ...ring,
          keys: { ...ring.keys, other: (await makeRing(5)).keys![NEW_KEY]! },
        },
        resumeFrom: dry,
      },
      // Rows that were left out, hidden again.
      { resumeFrom: { ...dry, problems: -1 } },
      { resumeFrom: { ...dry, problems: NaN } },
      { resumeFrom: { ...dry, phase: "check" } },
      // From a version that didn't write down the run.
      { resumeFrom: JSON.parse(JSON.stringify({ ...dry, run: undefined })) },
    ];
    for (const options of refused) {
      await expect(run({ ...limits, ...options })).rejects.toThrow(
        "resumeFrom is not from a run with the same options",
      );
    }
    expect(updates()).toEqual([]);
    expect(dump(db)).toEqual(before);
    // Its own run takes it, also with other limits.
    expect((await run({ resumeFrom: dry })).ok).toBe(true);
  });

  it("takes an empty column for one without secrets, as the adapters do", async () => {
    const tables = [
      ["connections", "options"],
      ["email_providers", "credentials"],
      ["actions", "secrets"],
      ["action_versions", "secrets"],
      ["hook_code", "secrets"],
      ["tenants", "mfa"],
    ];
    for (const [table, column] of tables) {
      const owner = table === "tenants" ? "id" : "tenant_id";
      db.sqlite
        .prepare(`UPDATE ${table} SET ${column} = '' WHERE ${owner} = ?`)
        .run(TENANT);
    }
    const reader = worker(db.data, ring, true);
    const { connections } = await reader.connections.list(TENANT);
    expect(connections[0]?.options).toEqual({});
    expect((await reader.actions.list(TENANT)).actions).toHaveLength(1);
    expect(await reader.emailProviders.get(TENANT)).not.toBeNull();
    expect(await reader.tenants.get(TENANT)).not.toBeNull();

    const result = await run({ write: true, encryptPlaintext: true });
    expect(result).toMatchObject({ ok: true, problems: [] });
    expect((await scan()).canRemoveOldKeys).toBe(true);

    // The adapter can't read this one.
    db.sqlite
      .prepare(
        `UPDATE migration_sources SET credentials = '' WHERE tenant_id = ?`,
      )
      .run(TENANT);
    await expect(reader.migrationSources!.list(TENANT)).rejects.toThrow();
    expect((await run()).problems).toMatchObject([
      { table: "migration_sources", problem: "unreadable" },
    ]);
  });

  it("leaves JSON that would not survive being written again", async () => {
    const secret = await encryptFieldWithRing("SECRET", ring);
    const values = {
      number: `{"client_secret":"${secret}","big":12345678901234567890}`,
      repeated: `{"client_secret":"${secret}","client_secret":"x"}`,
      broken: `{"client_secret":"${secret}"`,
      list: `["${secret}"]`,
      // Encrypted where AuthHero doesn't decrypt.
      elsewhere: `{"client_secret":"${secret}","note":"${secret}"}`,
    };
    for (const [id, options] of Object.entries(values)) {
      await db.data.connections.create(TENANT, {
        id,
        name: id,
        strategy: "oidc",
        options: {},
      });
      db.sqlite
        .prepare(`UPDATE connections SET options = ? WHERE id = ?`)
        .run(options, id);
    }
    const result = await run({ write: true });
    const problems = Object.fromEntries(
      result.problems.map(({ row, problem }) => [row[1], problem]),
    );
    expect(problems).toEqual({
      number: "not_rewritable",
      repeated: "unexpected",
      broken: "unreadable",
      list: "unexpected",
      elsewhere: "unexpected",
    });
    for (const [id, options] of Object.entries(values)) {
      expect(
        db.all(`SELECT options FROM connections WHERE id = ?`, id)[0],
      ).toEqual({ options });
    }
    expect(JSON.stringify(result)).not.toMatch(/SECRET|enc:v1/);
  });

  it("refuses a database that isn't the tenant's own", async () => {
    await expect(run({ tenantId: "other" })).rejects.toThrow(
      "The tenant is not in this database",
    );
    await expect(run({ inheritedFrom: [] })).rejects.toThrow(
      "Rows of other tenants",
    );
    const controlPlane = openDatabase(true);
    await createTenants(controlPlane.data);
    for (const id of [CONTROL_PLANE, TENANT]) {
      await saveSecrets(worker(controlPlane.data, ring, false), id);
    }
    // Without operations, as nothing in it is under the tenant's key.
    const before = dump(controlPlane);
    await expect(
      run({ database: controlPlane.database, write: true }),
    ).rejects.toThrow("Nothing in this database can be opened");
    expect(dump(controlPlane)).toEqual(before);

    const now = new Date().toISOString();
    controlPlane.sqlite
      .prepare(
        `INSERT INTO tenant_operations (id, tenant_id, kind, status, engine, created_at, updated_at) VALUES ('op', ?, 'sync-defaults', 'pending', 'inline', ?, ?)`,
      )
      .run(TENANT, now, now);
    await expect(run({ database: controlPlane.database })).rejects.toThrow(
      "database of a control plane",
    );
    expect(updates()).toEqual([]);
  });

  it("refuses the same key under two names, and options that don't fit", async () => {
    const same = { ...ring, default: ring.keys![NEW_KEY]! };
    await expect(run({ ring: same })).rejects.toThrow("same as an old key");
    await expect(run({ keyId: "missing" })).rejects.toThrow("not in the key");
    await expect(run({ batchSize: 0 })).rejects.toThrow("batchSize");
    await expect(run({ maxCalls: 3 })).rejects.toThrow("maxCalls");
    await expect(
      run({
        resumeFrom: {
          run: "",
          phase: "rows",
          table: "x",
          column: "y",
          after: [],
          problems: 0,
        },
      }),
    ).rejects.toThrow("resumeFrom");
  });
});
