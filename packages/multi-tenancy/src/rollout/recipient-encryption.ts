import {
  Action,
  Connection,
  EmailProvider,
  HookCode,
  KeyRing,
  ResourceServer,
  decryptField,
  decryptFieldWithRing,
  encryptFieldWithRing,
  isEncrypted,
  mapSecretFields,
  parseKeyId,
} from "authhero";
import { collectCiphertext, findUndecryptableKeyIds } from "./ciphertext";

/**
 * Re-encryption of the secrets in a push under the recipient tenant's own key,
 * so the recipient needs no key of the control plane and no other tenant can
 * read what it was sent.
 */

export interface RecipientKey {
  /**
   * Names the key in every value encrypted with it (`enc:v1:<id>:...`), and is
   * what a sync detects a rotation by. Give a new key a new id, never reuse one.
   * Only `[A-Za-z0-9_-]`.
   */
  id: string;
  /** AES-256-GCM, see `loadEncryptionKey`. */
  key: CryptoKey;
}

export interface RecipientEncryption {
  /**
   * The recipient tenant's own key. A tenant without one is not sent anything:
   * there is no fallback to a key of the control plane.
   */
  getRecipientKey: (
    tenantId: string,
  ) => Promise<RecipientKey | null | undefined>;
  /** Opens the secrets as the control plane stores them. Never sent. */
  sourceKeyRing: KeyRing;
}

/** The rows of a push that hold secrets. */
interface SecretRows {
  connections: Connection[];
  resourceServers: ResourceServer[];
  actions?: Action[];
  hookCode?: HookCode[];
  emailProvider: EmailProvider | null;
}

export interface RecipientEncryptor {
  keyId: string;
  /**
   * A copy of `rows` with every secret encrypted for the recipient, and without
   * the `signing_secret` of resource servers.
   */
  encrypt<T extends SecretRows>(rows: T): Promise<T>;
}

/** Nothing was sent. The message never holds a secret or a key. */
export class RecipientEncryptionError extends Error {
  constructor(tenantId: string, reason: string) {
    super(
      `Cannot encrypt config for tenant "${tenantId}": ${reason}. Nothing was sent.`,
    );
    this.name = "RecipientEncryptionError";
  }
}

/**
 * Resource servers as an encrypted push carries them. `signing_secret` is not
 * encrypted at rest and nothing on the recipient's side reads it, so it stays
 * behind.
 */
function withoutSigningSecrets(
  resourceServers: ResourceServer[],
): ResourceServer[] {
  return resourceServers.map(({ signing_secret: _, ...rest }) => rest);
}

/** The recipient refused a push. The message never holds a secret or a key. */
export class RecipientSecretsError extends Error {
  constructor(reason: string) {
    super(`Cannot accept the payload: ${reason}. Nothing was written.`);
    this.name = "RecipientSecretsError";
  }
}

/**
 * The recipient's side of `createRecipientEncryptor`: throws unless every secret
 * in `rows` is encrypted under one of the recipient's own keys and `ring` can
 * open it.
 */
export async function assertEncryptedForRecipient(
  rows: Partial<SecretRows>,
  ring: KeyRing,
  ownKeyIds: string[],
): Promise<void> {
  const quoted = (ids: string[]) => ids.map((id) => `"${id}"`).join(", ");

  const missing = await findUndecryptableKeyIds(rows, ring);
  if (missing.length > 0) {
    throw new RecipientSecretsError(
      `the key ring cannot decrypt key id(s) ${quoted(missing)}`,
    );
  }

  const present = new Set<string>();
  collectCiphertext(rows, present);
  const foreign = new Set<string>();
  for (const value of present) {
    const keyId = parseKeyId(value);
    if (!keyId || !ownKeyIds.includes(keyId)) foreign.add(keyId ?? "default");
  }
  if (foreign.size > 0) {
    throw new RecipientSecretsError(
      `key id(s) ${quoted([...foreign].sort())} are not this tenant's own`,
    );
  }

  const mustBeEncrypted = (label: string) => async (value: string) => {
    if (!isEncrypted(value)) {
      throw new RecipientSecretsError(`a secret of ${label} is not encrypted`);
    }
    return value;
  };
  for (const row of rows.connections ?? []) {
    await mapSecretFields.connection(
      row,
      mustBeEncrypted(`connection "${row.name}"`),
    );
  }
  for (const row of rows.actions ?? []) {
    await mapSecretFields.action(row, mustBeEncrypted(`action "${row.name}"`));
  }
  for (const row of rows.hookCode ?? []) {
    await mapSecretFields.hookCode(
      row,
      mustBeEncrypted(`hook code "${row.id}"`),
    );
  }
  if (rows.emailProvider) {
    await mapSecretFields.emailProvider(
      rows.emailProvider,
      mustBeEncrypted("the email provider"),
    );
  }
  for (const row of rows.resourceServers ?? []) {
    if (row.signing_secret) {
      throw new RecipientSecretsError(
        `a secret of resource server "${row.identifier}" is not encrypted`,
      );
    }
  }
}

/**
 * Looks up the recipient's key and checks it. The causes of failures are left
 * out of the errors, because they come from the host and from values that could
 * not be opened.
 */
export async function createRecipientEncryptor(
  { getRecipientKey, sourceKeyRing }: RecipientEncryption,
  tenantId: string,
): Promise<RecipientEncryptor> {
  const fail = (reason: string) =>
    new RecipientEncryptionError(tenantId, reason);

  let recipient: RecipientKey | null | undefined;
  try {
    recipient = await getRecipientKey(tenantId);
  } catch {
    throw fail("looking up its key failed");
  }
  if (!recipient) throw fail("it has no key");

  const { id: keyId, key } = recipient;
  if (!keyId) throw fail("its key has no id");
  const ring: KeyRing = { default: key, keys: { [keyId]: key } };

  let probe: string;
  try {
    probe = await encryptFieldWithRing(crypto.randomUUID(), ring, keyId);
  } catch {
    throw fail("its key or key id is not valid");
  }
  // Handing out a key the control plane itself uses is what this prevents.
  for (const sourceKey of [
    sourceKeyRing.default,
    ...Object.values(sourceKeyRing.keys ?? {}),
  ]) {
    const opened = await decryptField(probe, sourceKey).then(
      () => true,
      () => false,
    );
    if (opened) throw fail("its key is one of the control plane's own keys");
  }

  return {
    keyId,
    async encrypt(rows) {
      const encrypted = new Set<string>();
      const forRow = (label: string) => async (stored: string) => {
        let plaintext: string;
        try {
          plaintext = await decryptFieldWithRing(stored, sourceKeyRing);
        } catch {
          throw fail(`a secret of ${label} cannot be decrypted`);
        }
        // Always a fresh random nonce. Change detection does not depend on the
        // result: the hash covers the stored values, and rows are compared
        // decrypted.
        const value = await encryptFieldWithRing(plaintext, ring, keyId);
        encrypted.add(value);
        return value;
      };

      const connections = await Promise.all(
        rows.connections.map((row) =>
          mapSecretFields.connection(row, forRow(`connection "${row.name}"`)),
        ),
      );
      const actions =
        rows.actions &&
        (await Promise.all(
          rows.actions.map((row) =>
            mapSecretFields.action(row, forRow(`action "${row.name}"`)),
          ),
        ));
      const hookCode =
        rows.hookCode &&
        (await Promise.all(
          rows.hookCode.map((row) =>
            mapSecretFields.hookCode(row, forRow(`hook code "${row.id}"`)),
          ),
        ));
      const emailProvider =
        rows.emailProvider &&
        (await mapSecretFields.emailProvider(
          rows.emailProvider,
          forRow("the email provider"),
        ));

      const result = {
        ...rows,
        connections,
        resourceServers: withoutSigningSecrets(rows.resourceServers),
        ...(actions ? { actions } : {}),
        ...(hookCode ? { hookCode } : {}),
        emailProvider,
      };
      // Ciphertext anywhere else is still under a key of the control plane.
      const present = new Set<string>();
      collectCiphertext(result, present);
      for (const value of present) {
        if (!encrypted.has(value)) {
          throw fail("an encrypted value is in a field that is not a secret");
        }
      }
      return result;
    },
  };
}
