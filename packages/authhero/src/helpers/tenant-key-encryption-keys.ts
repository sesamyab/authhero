import { encodeBase64Url } from "@authhero/adapter-interfaces";
import { decodeEncryptionKey } from "../utils/field-encryption";
import type { KeyEncryptionKeyProvider } from "./user-data-encryption";

/**
 * Key-encryption keys (KEKs) for user keys, one per tenant, derived from the
 * `ENCRYPTION_KEY` that already encrypts secret fields (#1979).
 *
 * The root key itself never wraps anything here. Both values below come from it
 * with HKDF-SHA-256, without a salt since the root is random already. The `info`
 * is the UTF-8 of a JSON array, so no two purposes or tenants share one:
 *
 *   KEK (AES-256-GCM)       ["authhero:user-key-kek:v1", tenant_id]
 *   fingerprint (128 bits)  ["authhero:user-key-kek-id:v1"]
 *
 * The `kek_id` is `hkdf-v1.<fingerprint in base64url>`. It names the derivation
 * and the root key, and follows from the key itself, so it can't be given to
 * another key by mistake. The fingerprint tells nothing about the key.
 *
 * Any change to this makes stored keys unreadable, unless it gets a new version
 * and `get` keeps the old one.
 */

const DERIVATION = "hkdf-v1";
const KEK_LABEL = "authhero:user-key-kek:v1";
const FINGERPRINT_LABEL = "authhero:user-key-kek-id:v1";
const FINGERPRINT_BITS = 128;

function hkdf(...info: string[]) {
  return {
    name: "HKDF",
    hash: "SHA-256",
    salt: new Uint8Array(0),
    info: new TextEncoder().encode(JSON.stringify(info)),
  };
}

async function loadRoot(encryptionKey: string) {
  const root = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(decodeEncryptionKey(encryptionKey)),
    "HKDF",
    false,
    ["deriveBits", "deriveKey"],
  );
  const fingerprint = await crypto.subtle.deriveBits(
    hkdf(FINGERPRINT_LABEL),
    root,
    FINGERPRINT_BITS,
  );
  return {
    kek_id: `${DERIVATION}.${encodeBase64Url(new Uint8Array(fingerprint))}`,
    derive: (tenant_id: string) =>
      crypto.subtle.deriveKey(
        hkdf(KEK_LABEL, tenant_id),
        root,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      ),
  };
}

/**
 * Create the provider from the base64 value of `ENCRYPTION_KEY`. It is checked
 * as by `loadEncryptionKey`, and a wrong one is refused here, not at first use.
 *
 * `previous` are root keys that were replaced. They only open what was wrapped
 * under them. Before one is dropped, every user key that names it has to be
 * wrapped again, also those in a backup that may still be restored. Without that
 * the data is lost.
 *
 * Everyone with the root key can derive the KEK of every tenant, and as long as
 * the root exists the KEK of a single tenant can't be destroyed. Removing a
 * tenant takes the deletion of its rows in `user_keys` and the expiry of the
 * backups that hold them.
 */
export async function createTenantKeyEncryptionKeys(
  encryptionKey: string,
  previous: string[] = [],
): Promise<KeyEncryptionKeyProvider> {
  const current = await loadRoot(encryptionKey);
  const roots = [current, ...(await Promise.all(previous.map(loadRoot)))];

  return {
    async active(tenant_id) {
      return {
        kek_id: current.kek_id,
        key: await current.derive(tenant_id),
      };
    },
    async get(tenant_id, kek_id) {
      const root = roots.find((candidate) => candidate.kek_id === kek_id);
      return root ? root.derive(tenant_id) : null;
    },
  };
}
