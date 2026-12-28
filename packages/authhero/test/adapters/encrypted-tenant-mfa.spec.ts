import { describe, it, expect, beforeEach } from "vitest";
import { Kysely, SqliteDialect } from "kysely";
import SQLite from "better-sqlite3";
import createAdapters, {
  Database,
  migrateToLatest,
} from "@authhero/kysely-adapter";
import {
  CreateTenantParams,
  DataAdapters,
  encodeBase64,
  Tenant,
} from "@authhero/adapter-interfaces";
import {
  createEncryptedDataAdapter,
  createEncryptedDataAdapterWithKeyRing,
  loadEncryptionKey,
} from "../../src";

// Contains characters outside the base64url alphabet, so it can never appear
// inside ciphertext by chance.
const TOKEN = "twilio token!";
const ROTATED = "rotated token!";

async function randomKey() {
  return loadEncryptionKey(
    encodeBase64(crypto.getRandomValues(new Uint8Array(32))),
  );
}

// `mfa` is not part of CreateTenantParams, but the tenant importer and the
// tenant defaults pass whole tenant rows through `create`.
function tenantParams(
  auth_token: string,
  id?: string,
): CreateTenantParams & Pick<Tenant, "mfa"> {
  return {
    ...(id ? { id } : {}),
    friendly_name: "Tenant",
    mfa: mfaWith(auth_token),
  };
}

function mfaWith(auth_token: string): NonNullable<Tenant["mfa"]> {
  return {
    policy: "always",
    twilio: { sid: "AC123", auth_token, from: "+15550100" },
  };
}

async function setup() {
  const db = new Kysely<Database>({
    dialect: new SqliteDialect({ database: new SQLite(":memory:") }),
  });
  await migrateToLatest(db, false);

  const raw: DataAdapters = createAdapters(db);
  const key = await randomKey();
  const data = createEncryptedDataAdapter(raw, key);
  await raw.tenants.create({ id: "t1", friendly_name: "Test Tenant" });

  return { raw, data, key };
}

describe("encrypted tenant mfa.twilio.auth_token", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => {
    ctx = await setup();
  });

  async function storedTwilio(id: string) {
    return (await ctx.raw.tenants.get(id))?.mfa?.twilio;
  }

  it("encrypts on update and decrypts on get and list", async () => {
    await ctx.data.tenants.update("t1", { mfa: mfaWith(TOKEN) });

    const stored = await storedTwilio("t1");
    expect(stored?.auth_token).toMatch(/^enc:v1:/);
    expect(stored?.auth_token).not.toContain(TOKEN);
    // Only the token is a secret.
    expect(stored?.sid).toBe("AC123");
    expect(stored?.from).toBe("+15550100");

    const tenant = await ctx.data.tenants.get("t1");
    expect(tenant?.mfa?.twilio).toEqual(mfaWith(TOKEN).twilio);
    expect(tenant?.mfa?.policy).toBe("always");

    const { tenants } = await ctx.data.tenants.list();
    expect(tenants.find((t) => t.id === "t1")?.mfa?.twilio?.auth_token).toBe(
      TOKEN,
    );
  });

  it("encrypts on create and returns the plaintext token to the caller", async () => {
    const created = await ctx.data.tenants.create(tenantParams(TOKEN, "t2"));

    expect(created.id).toBe("t2");
    expect(created.mfa?.twilio?.auth_token).toBe(TOKEN);
    expect((await storedTwilio("t2"))?.auth_token).toMatch(/^enc:v1:/);
    expect((await ctx.data.tenants.get("t2"))?.mfa?.twilio?.auth_token).toBe(
      TOKEN,
    );
  });

  it("passes create options through", async () => {
    const created_at = "2020-01-01T00:00:00.000Z";
    const created = await ctx.data.tenants.create(tenantParams(TOKEN, "t2"), {
      importMetadata: { created_at },
    });
    expect(created.created_at).toBe(created_at);
  });

  it("keeps the id it is given, even an empty one", async () => {
    const created = await ctx.data.tenants.create({
      id: "",
      friendly_name: "Tenant",
    });
    expect(created.id).toBe("");
  });

  it("reads legacy plaintext and encrypts it on the next write", async () => {
    await ctx.raw.tenants.update("t1", { mfa: mfaWith(TOKEN) });
    expect((await storedTwilio("t1"))?.auth_token).toBe(TOKEN);

    const tenant = await ctx.data.tenants.get("t1");
    expect(tenant?.mfa?.twilio?.auth_token).toBe(TOKEN);
    const { tenants } = await ctx.data.tenants.list();
    expect(tenants[0]?.mfa?.twilio?.auth_token).toBe(TOKEN);

    await ctx.data.tenants.update("t1", { mfa: tenant?.mfa });
    expect((await storedTwilio("t1"))?.auth_token).toMatch(/^enc:v1:/);
    expect((await ctx.data.tenants.get("t1"))?.mfa?.twilio?.auth_token).toBe(
      TOKEN,
    );
  });

  it("does not double-encrypt an already-encrypted token", async () => {
    await ctx.data.tenants.update("t1", { mfa: mfaWith(TOKEN) });
    const ciphertext = (await storedTwilio("t1"))!.auth_token!;

    await ctx.data.tenants.update("t1", { mfa: mfaWith(ciphertext) });
    expect((await storedTwilio("t1"))?.auth_token).toBe(ciphertext);
  });

  it("leaves the stored token alone when updating another field", async () => {
    await ctx.data.tenants.update("t1", { mfa: mfaWith(TOKEN) });
    await ctx.data.tenants.update("t1", { friendly_name: "Renamed" });

    const tenant = await ctx.data.tenants.get("t1");
    expect(tenant?.friendly_name).toBe("Renamed");
    expect(tenant?.mfa?.twilio?.auth_token).toBe(TOKEN);
  });

  it("handles tenants without mfa, without twilio and without a token", async () => {
    expect((await ctx.data.tenants.get("t1"))?.mfa).toBeUndefined();
    expect(await ctx.data.tenants.get("missing")).toBeNull();

    await ctx.data.tenants.update("t1", { mfa: { policy: "never" } });
    expect((await ctx.data.tenants.get("t1"))?.mfa).toEqual({
      policy: "never",
    });

    await ctx.data.tenants.update("t1", { mfa: { twilio: { sid: "AC1" } } });
    expect((await ctx.data.tenants.get("t1"))?.mfa?.twilio).toEqual({
      sid: "AC1",
    });
  });

  it("encrypts writes performed inside a transaction", async () => {
    await ctx.data.transaction(async (trx) => {
      await trx.tenants.update("t1", { mfa: mfaWith(TOKEN) });
      expect((await trx.tenants.get("t1"))?.mfa?.twilio?.auth_token).toBe(
        TOKEN,
      );
    });
    expect((await storedTwilio("t1"))?.auth_token).toMatch(/^enc:v1:/);
  });

  it("selects the key by tenant id with a key ring", async () => {
    const ring = { default: ctx.key, keys: { cp: await randomKey() } };
    const data = createEncryptedDataAdapterWithKeyRing(ctx.raw, ring, {
      resolveEncryptKeyId: (tenantId) => (tenantId === "cp" ? "cp" : undefined),
    });

    await data.tenants.create(tenantParams(TOKEN, "cp"));
    await data.tenants.update("t1", { mfa: mfaWith(TOKEN) });
    expect((await storedTwilio("cp"))?.auth_token).toMatch(/^enc:v1:cp:/);
    expect((await storedTwilio("t1"))?.auth_token).toMatch(/^enc:v1:[^:]+$/);

    // One list mixes rows encrypted under different keys.
    const { tenants } = await data.tenants.list();
    expect(tenants.map((t) => t.mfa?.twilio?.auth_token)).toEqual([
      TOKEN,
      TOKEN,
    ]);

    await data.tenants.update("cp", { mfa: mfaWith(ROTATED) });
    expect((await storedTwilio("cp"))?.auth_token).toMatch(/^enc:v1:cp:/);
    expect((await data.tenants.get("cp"))?.mfa?.twilio?.auth_token).toBe(
      ROTATED,
    );
  });

  it("resolves the key for the id a created tenant is stored under", async () => {
    const resolvedFor: string[] = [];
    const data = createEncryptedDataAdapterWithKeyRing(
      ctx.raw,
      { default: ctx.key },
      {
        resolveEncryptKeyId: (tenantId) => {
          resolvedFor.push(tenantId);
          return undefined;
        },
      },
    );

    const generated = await data.tenants.create(tenantParams(TOKEN));
    expect(generated.id).toBeTruthy();
    const imported = await data.tenants.create(tenantParams(TOKEN, "param"), {
      importMetadata: { id: "imported" },
    });
    expect(imported.id).toBe("imported");
    expect(new Set(resolvedFor)).toEqual(new Set([generated.id, "imported"]));
  });
});
