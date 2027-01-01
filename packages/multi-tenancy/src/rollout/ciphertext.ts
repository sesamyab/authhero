import {
  KeyRing,
  canDecrypt,
  decryptFieldWithRing,
  isEncrypted,
  parseKeyId,
} from "authhero";

/** Collects every encrypted value in `value`, at any depth. */
export function collectCiphertext(value: unknown, out: Set<string>) {
  if (typeof value === "string") {
    if (isEncrypted(value)) out.add(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectCiphertext(item, out);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectCiphertext(item, out);
  }
}

/**
 * Checks that `ring` can decrypt every ciphertext in the payload. Returns the
 * key ids it cannot (never the values), `default` for untagged ciphertext.
 */
export async function findUndecryptableKeyIds(
  payload: object,
  ring: KeyRing,
): Promise<string[]> {
  const ciphertexts = new Set<string>();
  collectCiphertext(payload, ciphertexts);
  const missing = new Set<string>();
  for (const value of ciphertexts) {
    if (!(await canDecrypt(value, ring))) {
      missing.add(parseKeyId(value) ?? "default");
    }
  }
  return [...missing].sort();
}

/**
 * A copy of `value` to compare rows by: two encryptions of the same secret under
 * the same key id become equal. A value `ring` cannot open is not changed, so it
 * differs from the one that replaces it. The result holds secrets in the clear:
 * only for a comparison in memory.
 */
export async function withComparableSecrets(
  value: unknown,
  ring: KeyRing,
): Promise<unknown> {
  if (typeof value === "string") {
    // Both stay strings, with a prefix each, so an opened secret never equals an
    // object or a plain string that happens to look like it.
    if (!isEncrypted(value)) return `stored:${value}`;
    try {
      const secret = await decryptFieldWithRing(value, ring);
      return `opened:${JSON.stringify([parseKeyId(value) ?? null, secret])}`;
    } catch {
      return `stored:${value}`;
    }
  }
  if (Array.isArray(value)) {
    return Promise.all(value.map((item) => withComparableSecrets(item, ring)));
  }
  if (value && typeof value === "object") {
    const entries = await Promise.all(
      Object.entries(value).map(async ([key, item]) => [
        key,
        await withComparableSecrets(item, ring),
      ]),
    );
    return Object.fromEntries(entries);
  }
  return value;
}
