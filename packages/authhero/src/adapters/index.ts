// Export cache adapters
export * from "./cache";

// At-rest encryption wrapper for sensitive credential fields
export {
  createEncryptedDataAdapter,
  createEncryptedDataAdapterWithKeyRing,
  mapSecretFields,
} from "./createEncryptedDataAdapter";
export type { EncryptKeyIdResolver } from "./createEncryptedDataAdapter";
export {
  loadEncryptionKey,
  encryptField,
  decryptField,
  encryptFieldWithRing,
  decryptFieldWithRing,
  parseKeyId,
  isEncrypted,
  canDecrypt,
} from "../utils/field-encryption";
export type { KeyRing } from "../utils/field-encryption";
