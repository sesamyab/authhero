import {
  decodeBase64Url,
  encodeBase64Url,
  type ErasureStorage,
  type SubjectGuard,
  type UserKey,
} from "@authhero/adapter-interfaces";

/**
 * Encryption of personal data under a key per user (#1979).
 *
 * Every (tenant, subject, purpose) has random 256-bit data keys, normally one,
 * each with a random id. They are stored only wrapped, under a key-encryption
 * key that the host provides. Once a data key is destroyed, what was sealed with
 * it can't be read any more.
 *
 * Both layers are AES-256-GCM with a random 96-bit IV and a 128-bit tag:
 *
 *   sealed value   v1.<key_id>.<iv>.<ciphertext and tag>
 *   wrapped key    v1.<iv>.<ciphertext and tag>
 *
 * IV and ciphertext are base64url without padding. The authenticated data is
 * the UTF-8 of a JSON array, so no two contexts give the same bytes:
 *
 *   sealed value   ["authhero:user-data:v1", tenant, subject, purpose, key_id]
 *   wrapped key    ["authhero:user-key:v1", tenant, subject, purpose, key_id, kek_id]
 *
 * The key is named by its id and not by its version, because a version can come
 * back: after a restore that lost a key, the next one has the same version. With
 * the id, the lost key is reported as missing, and it can be copied back under
 * any free version.
 *
 * A change to any of this needs a new format version.
 *
 * Nothing in AuthHero uses this yet.
 */

const FORMAT = "v1";
const DATA_LABEL = "authhero:user-data:v1";
const KEY_LABEL = "authhero:user-key:v1";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const KEY_ID_BYTES = 16;

// 12 bytes are 16 characters, and the ciphertext holds at least the 16-byte tag.
const ENCRYPTED = "([A-Za-z0-9_-]{16})\\.([A-Za-z0-9_-]{22,})";
const WRAPPED_KEY = new RegExp(`^v1\\.${ENCRYPTED}$`);
const SEALED_VALUE = new RegExp(
  `^v1\\.(key_[A-Za-z0-9_-]{1,60})\\.${ENCRYPTED}$`,
);

/**
 * Where the key-encryption keys (KEKs) come from. The keys are AES-256-GCM keys
 * with the usages `encrypt` and `decrypt`; see `importKeyEncryptionKey`.
 *
 * To rotate, return a new `kek_id` from `active` and keep the old one available
 * through `get` for as long as a stored key names it. A `kek_id` must never
 * stand for another key later.
 *
 * What a provider throws is not passed on, since it could contain the key.
 * Failures have to be logged by the provider itself.
 */
export interface KeyEncryptionKeyProvider {
  /** The key that new data keys of the tenant are wrapped with. */
  active(tenant_id: string): Promise<{ kek_id: string; key: CryptoKey }>;
  /** Null when the tenant has no such key, or has it no more. */
  get(tenant_id: string, kek_id: string): Promise<CryptoKey | null>;
}

/** What a value belongs to. It opens only with the context it was sealed with. */
export interface UserDataContext {
  tenant_id: string;
  /** The random id of the account instance, not the user_id. */
  subject_id: string;
  /** What the key protects, for example `audit`. */
  purpose: string;
}

/** The KEK that a stored key names isn't available. The data is not lost by it. */
interface KekUnavailable {
  outcome: "kek_unavailable";
  kek_id: string;
}

/**
 * Something was changed, or belongs to another tenant, subject, purpose or
 * key:
 *
 * - `envelope`: not a sealed value in a format this version knows
 * - `wrapped_key`: the stored key does not authenticate
 * - `value`: the key is fine, the sealed value does not authenticate
 */
interface Rejected<Part extends string> {
  outcome: "rejected";
  part: Part;
}

export type SealResult =
  | { outcome: "sealed"; sealed: string; key_id: string }
  /**
   * The subject isn't active, a generation has moved on, or there is a
   * tombstone. Nothing was sealed, and the plaintext must not be stored instead.
   */
  | { outcome: "refused" }
  | KekUnavailable
  | Rejected<"wrapped_key">;

export type OpenResult =
  | { outcome: "opened"; plaintext: Uint8Array }
  /** There is a tombstone for the subject: the data is gone on purpose. */
  | { outcome: "erased" }
  /**
   * No such key and no tombstone. The key was lost, for example by a restore, or
   * the key id in the envelope or the context is wrong. A key is never created
   * for it.
   */
  | { outcome: "key_missing"; key_id: string }
  | KekUnavailable
  | Rejected<"envelope" | "wrapped_key" | "value">;

export interface UserDataEncryption {
  /**
   * Seal under the active key of the subject and purpose. The first call
   * creates it. The length of the plaintext stays visible.
   */
  seal(
    context: UserDataContext,
    plaintext: Uint8Array,
    guard: SubjectGuard,
  ): Promise<SealResult>;
  /**
   * Open a sealed value. This does not decide whether the caller may read it,
   * nor whether the tenant is open.
   */
  open(context: UserDataContext, sealed: string): Promise<OpenResult>;
}

function authenticatedData(...parts: (string | number)[]) {
  return new TextEncoder().encode(JSON.stringify(parts));
}

function dataContext(context: UserDataContext, key_id: string) {
  const { tenant_id, subject_id, purpose } = context;
  return authenticatedData(DATA_LABEL, tenant_id, subject_id, purpose, key_id);
}

function keyContext(context: UserDataContext, key_id: string, kek_id: string) {
  const { tenant_id, subject_id, purpose } = context;
  return authenticatedData(
    KEY_LABEL,
    tenant_id,
    subject_id,
    purpose,
    key_id,
    kek_id,
  );
}

function importAesKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

/** Returns `<iv>.<ciphertext and tag>`. */
async function encrypt(
  key: CryptoKey,
  plaintext: Uint8Array<ArrayBuffer>,
  additionalData: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData },
    key,
    plaintext,
  );
  return `${encodeBase64Url(iv)}.${encodeBase64Url(new Uint8Array(ciphertext))}`;
}

/** Null when it does not authenticate. Any other failure is thrown. */
async function decrypt(
  key: CryptoKey,
  iv: string,
  ciphertext: string,
  additionalData: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer> | null> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = new Uint8Array(decodeBase64Url(ciphertext));
  } catch {
    // The right characters, but a length that base64 can't have.
    return null;
  }
  try {
    const plaintext = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: new Uint8Array(decodeBase64Url(iv)),
        additionalData,
      },
      key,
      bytes,
    );
    return new Uint8Array(plaintext);
  } catch (error) {
    // The only error for a failed tag. Others, such as a key without the
    // `decrypt` usage, are mistakes in the setup and not tampering.
    if (error instanceof Error && error.name === "OperationError") return null;
    throw new Error("Decrypting failed: the key can't be used for it");
  }
}

/** Import 32 random bytes as a KEK that can't be exported again. */
export async function importKeyEncryptionKey(
  raw: Uint8Array,
): Promise<CryptoKey> {
  if (raw.byteLength !== KEY_BYTES) {
    throw new Error(`A key-encryption key must have ${KEY_BYTES} bytes`);
  }
  return importAesKey(new Uint8Array(raw));
}

async function fromProvider<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    throw new Error("The key-encryption key could not be read");
  }
}

/**
 * Seal and open personal data with the keys in `storage`. Unwrapped keys live
 * only during a call. They are never cached, since a cached key would outlive
 * its erasure.
 */
export function createUserDataEncryption(
  storage: Pick<ErasureStorage, "keys" | "tombstones">,
  keks: KeyEncryptionKeyProvider,
): UserDataEncryption {
  /** A new wrapped data key. The unwrapped one is discarded here. */
  async function createCandidate(context: UserDataContext) {
    const { kek_id, key } = await fromProvider(() =>
      keks.active(context.tenant_id),
    );
    const key_id = `key_${encodeBase64Url(
      crypto.getRandomValues(new Uint8Array(KEY_ID_BYTES)),
    )}`;
    const raw = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
    try {
      const encrypted = await encrypt(
        key,
        raw,
        keyContext(context, key_id, kek_id),
      );
      return { key_id, kek_id, wrapped_dek: `${FORMAT}.${encrypted}` };
    } finally {
      raw.fill(0);
    }
  }

  async function unwrap(
    context: UserDataContext,
    { key_id, kek_id, wrapped_dek }: UserKey,
  ): Promise<CryptoKey | KekUnavailable | Rejected<"wrapped_key">> {
    const [, iv, ciphertext] = WRAPPED_KEY.exec(wrapped_dek) ?? [];
    if (!iv || !ciphertext) return { outcome: "rejected", part: "wrapped_key" };

    const kek = await fromProvider(() => keks.get(context.tenant_id, kek_id));
    if (!kek) return { outcome: "kek_unavailable", kek_id };

    const raw = await decrypt(
      kek,
      iv,
      ciphertext,
      keyContext(context, key_id, kek_id),
    );
    if (!raw) return { outcome: "rejected", part: "wrapped_key" };
    try {
      return raw.byteLength === KEY_BYTES
        ? await importAesKey(raw)
        : { outcome: "rejected", part: "wrapped_key" };
    } finally {
      raw.fill(0);
    }
  }

  return {
    async seal(context, plaintext, guard) {
      const { tenant_id, subject_id, purpose } = context;
      const candidate = await createCandidate(context);
      const stored = await storage.keys.insertFirst(
        tenant_id,
        { subject_id, purpose, ...candidate },
        guard,
      );
      if (!stored) return { outcome: "refused" };

      // The stored key can be another caller's, or an older one. The candidate
      // is never used itself, only what comes back from the storage.
      const key = await unwrap(context, stored);
      if ("outcome" in key) return key;

      const { key_id } = stored;
      const encrypted = await encrypt(
        key,
        new Uint8Array(plaintext),
        dataContext(context, key_id),
      );
      return {
        outcome: "sealed",
        sealed: `${FORMAT}.${key_id}.${encrypted}`,
        key_id,
      };
    },

    async open(context, sealed) {
      const { tenant_id, subject_id, purpose } = context;
      const [, key_id, iv, ciphertext] = SEALED_VALUE.exec(sealed) ?? [];
      if (!key_id || !iv || !ciphertext) {
        return { outcome: "rejected", part: "envelope" };
      }

      const stored = await storage.keys.get(
        tenant_id,
        subject_id,
        purpose,
        key_id,
      );
      if (!stored) {
        const tombstone = await storage.tombstones.get(
          tenant_id,
          "user",
          subject_id,
        );
        return tombstone
          ? { outcome: "erased" }
          : { outcome: "key_missing", key_id };
      }

      const key = await unwrap(context, stored);
      if ("outcome" in key) return key;

      const plaintext = await decrypt(
        key,
        iv,
        ciphertext,
        dataContext(context, key_id),
      );
      return plaintext
        ? { outcome: "opened", plaintext }
        : { outcome: "rejected", part: "value" };
    },
  };
}
