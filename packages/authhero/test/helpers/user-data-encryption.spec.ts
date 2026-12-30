import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import SQLite from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createErasureStorage,
  migrateToLatest,
  type Database,
} from "@authhero/kysely-adapter";
import type {
  ErasureStorage,
  Tombstone,
  UserKey,
} from "@authhero/adapter-interfaces";
import {
  createUserDataEncryption,
  importKeyEncryptionKey,
  type UserDataContext,
} from "../../src/helpers/user-data-encryption";
import { createTenantKeyEncryptionKeys } from "../../src/helpers/tenant-key-encryption-keys";

const GUARD = { auth_generation: 1, traffic_generation: 1 };
const NOW = "2026-01-01T00:00:00.000Z";
const CONTEXT: UserDataContext = {
  tenant_id: "t1",
  subject_id: "sub_a",
  purpose: "audit",
};
const SECRET = "someone@example.invalid";

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (value: Uint8Array) => new TextDecoder().decode(value);
const aad = (...parts: (string | number)[]) =>
  Buffer.from(JSON.stringify(parts));

/** The contract of the storage, without a database. */
function memoryStorage() {
  const rows = new Map<string, UserKey>();
  const tombstones = new Map<string, Tombstone>();
  const id = (...parts: (string | number)[]) => JSON.stringify(parts);
  const of = (...parts: string[]) =>
    [...rows]
      .filter(([key]) => key.startsWith(id(...parts).replace("]", ",")))
      .map(([, row]) => row);
  const storage: Pick<ErasureStorage, "keys" | "tombstones"> = {
    keys: {
      async insertFirst(tenant_id, key, guard) {
        if (
          guard.auth_generation !== 1 ||
          tombstones.has(id(tenant_id, "user", key.subject_id))
        ) {
          return null;
        }
        const [active] = of(tenant_id, key.subject_id, key.purpose).sort(
          (a, b) => b.key_version - a.key_version,
        );
        if (active) return active;
        const row = { ...key, key_version: 1, created_at: NOW };
        rows.set(id(tenant_id, key.subject_id, key.purpose, 1), row);
        return row;
      },
      async get(tenant_id, subject_id, purpose, key_id) {
        if (tombstones.has(id(tenant_id, "user", subject_id))) return null;
        return (
          of(tenant_id, subject_id, purpose).find(
            (row) => row.key_id === key_id,
          ) ?? null
        );
      },
    },
    tombstones: {
      async record(tenant_id, tombstone) {
        tombstones.set(
          id(tenant_id, tombstone.kind, tombstone.entity_id),
          tombstone,
        );
        return { outcome: "recorded", tombstone };
      },
      async get(tenant_id, kind, entity_id) {
        return tombstones.get(id(tenant_id, kind, entity_id)) ?? null;
      },
    },
  };
  return { rows, id, storage };
}

/** One random KEK per tenant and kek_id. */
function keyring() {
  const raw = new Map<string, Buffer>();
  const ring = {
    raw,
    current: "kek_1",
    async key(tenant_id: string, kek_id: string) {
      const id = `${tenant_id}/${kek_id}`;
      const existing = raw.get(id) ?? randomBytes(32);
      raw.set(id, existing);
      return importKeyEncryptionKey(existing);
    },
    active: vi.fn(async (tenant_id: string) => ({
      kek_id: ring.current,
      key: await ring.key(tenant_id, ring.current),
    })),
    get: vi.fn(async (tenant_id: string, kek_id: string) =>
      raw.has(`${tenant_id}/${kek_id}`) ? ring.key(tenant_id, kek_id) : null,
    ),
  };
  return ring;
}

describe("user data encryption", () => {
  let memory: ReturnType<typeof memoryStorage>;
  let keks: ReturnType<typeof keyring>;
  let encryption: ReturnType<typeof createUserDataEncryption>;

  beforeEach(() => {
    memory = memoryStorage();
    keks = keyring();
    encryption = createUserDataEncryption(memory.storage, keks);
  });

  async function seal(context = CONTEXT, value = SECRET) {
    const result = await encryption.seal(context, bytes(value), GUARD);
    if (result.outcome !== "sealed") throw new Error(result.outcome);
    return result.sealed;
  }

  async function open(sealed: string, context = CONTEXT) {
    const result = await encryption.open(context, sealed);
    return result.outcome === "opened" ? text(result.plaintext) : result;
  }

  const row = (context = CONTEXT, version = 1) => {
    const { tenant_id, subject_id, purpose } = context;
    const key = memory.id(tenant_id, subject_id, purpose, version);
    const stored = memory.rows.get(key);
    if (!stored) throw new Error("no such key");
    return { key, stored };
  };

  it("opens what it sealed, and nothing readable is stored", async () => {
    const sealed = await seal();
    expect(await open(sealed)).toBe(SECRET);
    expect(sealed).not.toContain(SECRET);
    expect(sealed.split(".")[1]).toBe(row().stored.key_id);
    expect(row().stored.key_id).toMatch(/^key_[A-Za-z0-9_-]{22}$/);
    // A new IV every time.
    expect(await seal()).not.toBe(sealed);
    expect(memory.rows.size).toBe(1);
  });

  it("keeps empty and binary values", async () => {
    expect(await open(await seal(CONTEXT, ""))).toBe("");
    const binary = new Uint8Array(randomBytes(70_000));
    const result = await encryption.seal(CONTEXT, binary, GUARD);
    if (result.outcome !== "sealed") throw new Error(result.outcome);
    const opened = await encryption.open(CONTEXT, result.sealed);
    expect(opened).toEqual({ outcome: "opened", plaintext: binary });
  });

  // An independent reader and writer of the documented format. If this fails,
  // values that are already stored can't be read any more.
  it("has the documented format", async () => {
    const sealed = await seal();
    const kek = keks.raw.get("t1/kek_1");
    if (!kek) throw new Error("no KEK");
    const decipher = (key: Buffer, iv = "", body = "", data: Buffer) => {
      const raw = Buffer.from(body, "base64url");
      const d = createDecipheriv(
        "aes-256-gcm",
        key,
        Buffer.from(iv, "base64url"),
      );
      d.setAAD(data);
      d.setAuthTag(raw.subarray(-16));
      return Buffer.concat([d.update(raw.subarray(0, -16)), d.final()]);
    };
    const { key_id } = row().stored;
    const [, wrapIv, wrapBody] = row().stored.wrapped_dek.split(".");
    const dek = decipher(
      kek,
      wrapIv,
      wrapBody,
      aad("authhero:user-key:v1", "t1", "sub_a", "audit", key_id, "kek_1"),
    );
    expect(dek).toHaveLength(32);
    const data = aad("authhero:user-data:v1", "t1", "sub_a", "audit", key_id);
    const [, , iv, body] = sealed.split(".");
    expect(decipher(dek, iv, body, data).toString()).toBe(SECRET);

    const newIv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", dek, newIv).setAAD(data);
    const foreign = Buffer.concat([
      cipher.update("written elsewhere"),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    expect(
      await open(
        `v1.${key_id}.${newIv.toString("base64url")}.${foreign.toString("base64url")}`,
      ),
    ).toBe("written elsewhere");
  });

  it("seals with the stored key when first calls compete", async () => {
    const sealed = await Promise.all(
      Array.from({ length: 10 }, (_, i) => seal(CONTEXT, `value ${i}`)),
    );
    expect(memory.rows.size).toBe(1);
    expect(await Promise.all(sealed.map((value) => open(value)))).toEqual(
      sealed.map((_, i) => `value ${i}`),
    );
  });

  it("has a separate key per tenant, subject and purpose", async () => {
    for (const other of [
      { ...CONTEXT, tenant_id: "t2" },
      { ...CONTEXT, subject_id: "sub_b" },
      { ...CONTEXT, purpose: "profile" },
    ]) {
      const sealed = await seal();
      await seal(other);
      // The other context has a key of its own, and not this one.
      expect(await open(sealed, other)).toEqual({
        outcome: "key_missing",
        key_id: row().stored.key_id,
      });
    }
    expect(memory.rows.size).toBe(4);
  });

  it("binds the context to the sealed value, not only to the key", async () => {
    // The same data key, properly wrapped for every context.
    const dek = randomBytes(32);
    const place = async (context: UserDataContext, key_id = "key_same") => {
      const { tenant_id, subject_id, purpose } = context;
      await keks.key(tenant_id, "kek_1");
      const kek = keks.raw.get(`${tenant_id}/kek_1`);
      if (!kek) throw new Error("no KEK");
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", kek, iv).setAAD(
        aad(
          "authhero:user-key:v1",
          tenant_id,
          subject_id,
          purpose,
          key_id,
          "kek_1",
        ),
      );
      const body = Buffer.concat([
        cipher.update(dek),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
      const version = key_id === "key_same" ? 1 : 2;
      memory.rows.set(memory.id(tenant_id, subject_id, purpose, version), {
        key_id,
        subject_id,
        purpose,
        key_version: version,
        kek_id: "kek_1",
        wrapped_dek: `v1.${iv.toString("base64url")}.${body.toString("base64url")}`,
        created_at: NOW,
      });
    };
    await place(CONTEXT);
    const sealed = await seal();
    expect(await open(sealed)).toBe(SECRET);
    for (const other of [
      { ...CONTEXT, tenant_id: "t2" },
      { ...CONTEXT, subject_id: "sub_b" },
      { ...CONTEXT, purpose: "profile" },
    ]) {
      await place(other);
      expect(await open(sealed, other)).toEqual({
        outcome: "rejected",
        part: "value",
      });
    }
    await place(CONTEXT, "key_other");
    expect(await open(sealed.replace("key_same", "key_other"))).toEqual({
      outcome: "rejected",
      part: "value",
    });
  });

  it("rejects a stored key that was moved or changed", async () => {
    const sealed = await seal();
    const rejected = { outcome: "rejected", part: "wrapped_key" };
    const original = row().stored;

    // To another subject of the same tenant, under the same KEK.
    const other = { ...CONTEXT, subject_id: "sub_b" };
    memory.rows.set(memory.id("t1", "sub_b", "audit", 1), original);
    expect(await open(sealed, other)).toEqual(rejected);
    // To another purpose, and under another key id.
    memory.rows.set(memory.id("t1", "sub_a", "profile", 1), original);
    expect(await open(sealed, { ...CONTEXT, purpose: "profile" })).toEqual(
      rejected,
    );
    memory.rows.set(memory.id("t1", "sub_a", "audit", 2), {
      ...original,
      key_id: "key_other",
      key_version: 2,
    });
    expect(await open(sealed.replace(original.key_id, "key_other"))).toEqual(
      rejected,
    );
    memory.rows.delete(memory.id("t1", "sub_a", "audit", 2));

    // To another kek_id that stands for the same key.
    const kek = keks.raw.get("t1/kek_1");
    if (!kek) throw new Error("no KEK");
    keks.raw.set("t1/kek_same", kek);
    const { key } = row();
    memory.rows.set(key, { ...original, kek_id: "kek_same" });
    expect(await open(sealed)).toEqual(rejected);

    memory.rows.set(key, { ...original, wrapped_dek: "v2.something" });
    expect(await open(sealed)).toEqual(rejected);
    // A key that doesn't authenticate is never sealed with either.
    expect(await encryption.seal(CONTEXT, bytes(SECRET), GUARD)).toEqual(
      rejected,
    );
  });

  it("rejects a value when any byte of it is changed", async () => {
    const [format, key_id, iv = "", body = ""] = (await seal()).split(".");
    const flip = (encoded: string, index: number) => {
      const raw = Buffer.from(encoded, "base64url");
      raw[index] = (raw[index] ?? 0) ^ 1;
      return raw.toString("base64url");
    };
    const size = Buffer.from(body, "base64url").length;
    const changed = [
      ...Array.from({ length: 12 }, (_, i) => [flip(iv, i), body]),
      ...Array.from({ length: size }, (_, i) => [iv, flip(body, i)]),
      [iv, Buffer.from(body, "base64url").subarray(1).toString("base64url")],
    ];
    for (const [changedIv, changedBody] of changed) {
      expect(
        await open([format, key_id, changedIv, changedBody].join(".")),
      ).toEqual({ outcome: "rejected", part: "value" });
    }
  });

  it("rejects what is not an envelope without looking for a key", async () => {
    const sealed = await seal();
    const get = vi.spyOn(memory.storage.keys, "get");
    for (const other of [
      "",
      SECRET,
      sealed.replace("v1.", "v2."),
      sealed.replace("v1.key_", "v1."),
      sealed.replace("v1.key_", "v1.key_."),
      `v1.1.${sealed.split(".").slice(2).join(".")}`,
      `${sealed}\n`,
      `${sealed}=`,
      `${sealed}.x`,
      "v1.key_a.AAAAAAAAAAAAAAAA.AAAA",
    ]) {
      expect(await open(other)).toEqual({
        outcome: "rejected",
        part: "envelope",
      });
    }
    expect(get).not.toHaveBeenCalled();
  });

  it("tells a lost key from an erased subject, and creates neither", async () => {
    const sealed = await seal();
    const { key_id } = row().stored;
    memory.rows.clear();
    expect(await open(sealed)).toEqual({ outcome: "key_missing", key_id });
    expect(memory.rows.size).toBe(0);

    await memory.storage.tombstones.record("t1", {
      kind: "user",
      entity_id: "sub_a",
      operation_id: "op_1",
      journal_seq: 1,
      decided_at: NOW,
    });
    expect(await open(sealed)).toEqual({ outcome: "erased" });
    expect(await encryption.seal(CONTEXT, bytes(SECRET), GUARD)).toEqual({
      outcome: "refused",
    });
    expect(memory.rows.size).toBe(0);
  });

  it("reports a lost key as missing after the next one took its version", async () => {
    const before = await seal(CONTEXT, "before");
    const lost = row().stored;
    memory.rows.clear();
    const after = await seal(CONTEXT, "after");
    expect(row().stored.key_version).toBe(lost.key_version);
    expect(await open(before)).toEqual({
      outcome: "key_missing",
      key_id: lost.key_id,
    });

    // Copied back later, it needs a free version, and both can be read.
    memory.rows.set(memory.id("t1", "sub_a", "audit", 2), {
      ...lost,
      key_version: 2,
    });
    expect(await open(before)).toBe("before");
    expect(await open(after)).toBe("after");
  });

  it("does not keep a key from one call to the next", async () => {
    const sealed = await seal();
    expect(await open(sealed)).toBe(SECRET);
    memory.rows.clear();
    expect(await open(sealed)).toMatchObject({ outcome: "key_missing" });
  });

  it("refuses when the storage does", async () => {
    expect(
      await encryption.seal(CONTEXT, bytes(SECRET), {
        ...GUARD,
        auth_generation: 2,
      }),
    ).toEqual({ outcome: "refused" });
  });

  it("wraps new keys with the active KEK and still opens older ones", async () => {
    const sealed = await seal();
    keks.current = "kek_2";
    const other = { ...CONTEXT, subject_id: "sub_b" };
    const later = await seal(other);
    expect(row().stored.kek_id).toBe("kek_1");
    expect(row(other).stored.kek_id).toBe("kek_2");
    expect(await open(sealed)).toBe(SECRET);
    expect(await open(later, other)).toBe(SECRET);
    // The existing key stays in use, under the KEK it has.
    expect(await open(await seal())).toBe(SECRET);

    keks.raw.delete("t1/kek_1");
    const unavailable = { outcome: "kek_unavailable", kek_id: "kek_1" };
    expect(await open(sealed)).toEqual(unavailable);
    expect(await encryption.seal(CONTEXT, bytes(SECRET), GUARD)).toEqual(
      unavailable,
    );
    expect(await open(later, other)).toBe(SECRET);
  });

  it("rejects the KEK of another tenant", async () => {
    const sealed = await seal();
    await keks.key("t2", "kek_1");
    const foreign = keks.raw.get("t2/kek_1");
    if (!foreign) throw new Error("no KEK");
    keks.raw.set("t1/kek_1", foreign);
    expect(await open(sealed)).toEqual({
      outcome: "rejected",
      part: "wrapped_key",
    });
  });

  it("does not pass on what a provider or a wrong key says", async () => {
    const sealed = await seal();
    const failure = (promise: Promise<unknown>) =>
      promise.then(
        () => {
          throw new Error("expected a failure");
        },
        (error: unknown) => error,
      );
    keks.get.mockRejectedValueOnce(new Error("raw key 1234"));
    keks.active.mockRejectedValueOnce(new Error("raw key 1234"));
    for (const error of [await failure(open(sealed)), await failure(seal())]) {
      if (!(error instanceof Error)) throw new Error("expected an error");
      expect(error.message).toBe("The key-encryption key could not be read");
      expect(error.cause).toBeUndefined();
    }

    // A setup mistake is an error, not a report of tampering.
    const encryptOnly = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(32),
      "AES-GCM",
      false,
      ["encrypt"],
    );
    keks.get.mockResolvedValueOnce(encryptOnly);
    expect(String(await failure(open(sealed)))).toContain(
      "the key can't be used for it",
    );
  });

  it("imports only 256-bit KEKs, and not extractable", async () => {
    await expect(importKeyEncryptionKey(new Uint8Array(16))).rejects.toThrow(
      "32 bytes",
    );
    const key = await importKeyEncryptionKey(new Uint8Array(32));
    expect(key.extractable).toBe(false);
  });
});

describe("user data encryption with the kysely storage", () => {
  it("seals, opens and stops at a tombstone", async () => {
    const db = new Kysely<Database>({
      dialect: new SqliteDialect({ database: new SQLite(":memory:") }),
    });
    await migrateToLatest(db);
    const storage = createErasureStorage(db);
    const encryption = createUserDataEncryption(
      storage,
      await createTenantKeyEncryptionKeys(randomBytes(32).toString("base64")),
    );
    await storage.tenantGenerations.install("tenantId", 1);
    const { subject_id } = await storage.subjects.register(
      "tenantId",
      "email|userId",
    );
    const context = { tenant_id: "tenantId", subject_id, purpose: "audit" };

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        encryption.seal(context, bytes(SECRET), GUARD),
      ),
    );
    for (const result of results) {
      if (result.outcome !== "sealed") throw new Error(result.outcome);
      const opened = await encryption.open(context, result.sealed);
      if (opened.outcome !== "opened") throw new Error(opened.outcome);
      expect(text(opened.plaintext)).toBe(SECRET);
    }

    await storage.tombstones.record("tenantId", {
      kind: "user",
      entity_id: subject_id,
      operation_id: "op_1",
      journal_seq: 1,
      decided_at: NOW,
    });
    const [first] = results;
    if (first?.outcome !== "sealed") throw new Error("not sealed");
    expect(await encryption.open(context, first.sealed)).toEqual({
      outcome: "erased",
    });
    expect(await encryption.seal(context, bytes(SECRET), GUARD)).toEqual({
      outcome: "refused",
    });
  });
});
