import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import { userKeyInsertSchema } from "@authhero/adapter-interfaces";
import { createTenantKeyEncryptionKeys } from "../../src/helpers/tenant-key-encryption-keys";
import { loadEncryptionKey } from "../../src/utils/field-encryption";

const root = () => randomBytes(32).toString("base64");
const IV = new Uint8Array(12);

const encrypt = async (key: CryptoKey, text = "x") =>
  Buffer.from(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: IV },
      key,
      new TextEncoder().encode(text),
    ),
  ).toString("hex");

describe("tenant key-encryption keys", () => {
  // Node's own HKDF as a second implementation of what is documented. If this
  // fails, user keys that are already stored can't be unwrapped any more.
  it("derives keys and ids as documented", async () => {
    const value = Buffer.alloc(32, 7).toString("base64");
    const derive = (info: string[], length: number) =>
      Buffer.from(
        hkdfSync(
          "sha256",
          Buffer.from(value, "base64"),
          "",
          JSON.stringify(info),
          length,
        ),
      );
    const { kek_id, key } = await (
      await createTenantKeyEncryptionKeys(value)
    ).active("tenant å");
    expect(kek_id).toBe(
      `hkdf-v1.${derive(["authhero:user-key-kek-id:v1"], 16).toString("base64url")}`,
    );
    // Pinned as well, so that both sides can't change together.
    expect(kek_id).toBe("hkdf-v1.yWPBZM2AXyf1nHYyF98IpQ");
    const cipher = createCipheriv(
      "aes-256-gcm",
      derive(["authhero:user-key-kek:v1", "tenant å"], 32),
      IV,
    );
    expect(await encrypt(key)).toBe(
      Buffer.concat([
        cipher.update("x"),
        cipher.final(),
        cipher.getAuthTag(),
      ]).toString("hex"),
    );
  });

  it("never hands out ENCRYPTION_KEY itself, nor an extractable key", async () => {
    const value = root();
    const { key } = await (
      await createTenantKeyEncryptionKeys(value)
    ).active("t1");
    expect(key.extractable).toBe(false);
    expect(await encrypt(key)).not.toBe(
      await encrypt(await loadEncryptionKey(value)),
    );
    const own = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(value, "base64"),
      IV,
    );
    const sealed = Buffer.from(await encrypt(key), "hex");
    own.setAuthTag(sealed.subarray(-16));
    own.update(sealed.subarray(0, -16));
    expect(() => own.final()).toThrow();
  });

  it("gives every tenant a key of its own", async () => {
    const keks = await createTenantKeyEncryptionKeys(root());
    const tenants = [
      "t1",
      "T1",
      "t1 ",
      "",
      't1","x',
      "t1\\",
      "\ud800",
      "\ufffd",
    ];
    const seen = new Set<string>();
    for (const tenant_id of tenants) {
      const { kek_id, key } = await keks.active(tenant_id);
      const sealed = await encrypt(key);
      const again = await keks.get(tenant_id, kek_id);
      if (!again) throw new Error("no key");
      expect(await encrypt(again)).toBe(sealed);
      seen.add(sealed);
    }
    expect(seen.size).toBe(tenants.length);
  });

  it("keeps old and new root keys side by side", async () => {
    const [oldRoot, newRoot] = [root(), root()];
    const before = await createTenantKeyEncryptionKeys(oldRoot);
    const old = await before.active("t1");
    const during = await createTenantKeyEncryptionKeys(newRoot, [oldRoot]);
    const next = await during.active("t1");
    expect(next.kek_id).not.toBe(old.kek_id);

    const found = await during.get("t1", old.kek_id);
    if (!found) throw new Error("no key");
    expect(await encrypt(found)).toBe(await encrypt(old.key));

    const after = await createTenantKeyEncryptionKeys(newRoot);
    expect(await after.get("t1", old.kek_id)).toBeNull();
    expect(await after.get("t1", next.kek_id)).not.toBeNull();
    // Another derivation of the same root is not this one.
    expect(
      await after.get("t1", next.kek_id.replace("hkdf-v1", "hkdf-v2")),
    ).toBeNull();
  });

  it("has an id that the storage accepts and that hides the key", async () => {
    const value = root();
    const { kek_id } = await (
      await createTenantKeyEncryptionKeys(value)
    ).active("t1");
    expect(userKeyInsertSchema.shape.kek_id.safeParse(kek_id).success).toBe(
      true,
    );
    const bytes = Buffer.from(kek_id.slice("hkdf-v1.".length), "base64url");
    expect(bytes).toHaveLength(16);
    expect(Buffer.from(value, "base64").includes(bytes)).toBe(false);
    // The same key without padding is the same key.
    const unpadded = await createTenantKeyEncryptionKeys(
      value.replace("=", ""),
    );
    expect((await unpadded.active("t1")).kek_id).toBe(kek_id);
  });

  it("refuses what loadEncryptionKey refuses, also as a previous key", async () => {
    for (const wrong of [
      "",
      randomBytes(16).toString("base64"),
      "not base64!",
    ]) {
      const expected = await loadEncryptionKey(wrong).catch(String);
      expect(typeof expected).toBe("string");
      expect(await createTenantKeyEncryptionKeys(wrong).catch(String)).toBe(
        expected,
      );
      expect(
        await createTenantKeyEncryptionKeys(root(), [wrong]).catch(String),
      ).toBe(expected);
    }
  });
});
