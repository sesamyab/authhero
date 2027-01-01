/**
 * `@authhero/cloudflare-adapter/wfp` — the Workers-for-Platforms control-plane
 * sync surface. Kept out of the package's main entry because it imports the
 * app-level packages (`authhero`, `@authhero/multi-tenancy`), which are
 * **optional peer dependencies**: install them only if you import this subpath.
 */
export {
  createDispatchSyncDefaults,
  type DispatchSyncDefaultsOptions,
} from "./dispatch-sync-defaults";

export {
  createDispatchSyncConfig,
  type DispatchSyncConfigOptions,
} from "./dispatch-sync-config";

export {
  createDispatchDetach,
  type DispatchDetachOptions,
} from "./dispatch-detach";
export {
  createDispatchTenantMemberRequestStore,
  TENANT_MEMBER_REQUESTS_PATH,
  type DispatchTenantMemberRequestStoreOptions,
} from "./dispatch-tenant-member-requests";

export {
  createDispatchRenewSigningCertificates,
  type DispatchRenewSigningCertificatesOptions,
  type DispatchRenewSigningCertificatesResult,
} from "./dispatch-renew-signing-certificates";

export {
  createWfpTenantApp,
  type WfpTenantEnv,
  type WfpTenantAppOptions,
  type WfpTenantEncryptionKeys,
  type WfpTenantKeyVariables,
  type WfpSigningCertificateAuthority,
} from "./tenant-app";

export {
  createD1HttpSecretsDatabase,
  createD1SecretsDatabase,
  type D1HttpSecretsDatabaseOptions,
  type D1SecretsBinding,
} from "./secrets-database";

export {
  runTenantSecretsCommand,
  tenantSecretsOptions,
  type TenantSecretsCommandOptions,
  type TenantSecretsSource,
} from "./tenant-secrets";
