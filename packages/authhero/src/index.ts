import { createAssetsApp } from "./routes/assets";
import { OpenAPIHono } from "@hono/zod-openapi";
import { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import i18next from "i18next";
import { Bindings, Variables, AuthHeroConfig } from "./types";
import createManagementApi from "./routes/management-api";
import { createProxyControlPlaneApp } from "./routes/proxy-control-plane";
import { createMcpApp } from "./routes/mcp";
import createOauthApi from "./routes/auth-api";
import { createWidgetAssetRoutes } from "./routes/universal-login/widget-assets";
import createU2App from "./routes/universal-login/u2-index";
import { LEGACY_LOGIN_BASE_PATH, LOGIN_BASE_PATH } from "./login-path";
import createSamlpApi from "./routes/saml";
import { createScimApi } from "./routes/scim";
import createSetupApp from "./routes/setup";
import { createX509Certificate } from "./utils/encryption";
import { applyConfigMiddleware } from "./middlewares/apply-config";
import { en, it, nb, sv, pl, cs, fi, da } from "./locales";

export * from "@authhero/adapter-interfaces";
export * from "./types/Hooks";
export * from "./types/AuthHeroConfig";
export * from "./adapters";
export * from "./email-services";
export { createWidgetAssetRoutes } from "./routes/universal-login/widget-assets";
export { waitUntil } from "./helpers/wait-until";
export {
  mergeInheritedFields,
  resolveInheritedBranding,
  resolveInheritedTheme,
  sharesBranding,
  NON_INHERITED_BRANDING_FIELDS,
} from "./helpers/branding-inheritance";
export {
  toMutableResponse,
  ensureMutableResponse,
} from "./helpers/mutable-response";
export {
  cleanupUserSessions,
  cleanupSessions,
} from "./helpers/user-session-cleanup";
export type { UserSessionCleanupParams } from "./helpers/user-session-cleanup";
export { drainOutbox } from "./helpers/outbox-relay";
export type { EventDestination } from "./helpers/outbox-relay";
export type {
  OutboxMetric,
  OutboxMetricName,
  OutboxMetricsSink,
} from "./types/OutboxMetrics";
export { cleanupOutbox } from "./helpers/outbox-cleanup";
export { cleanupCodes } from "./helpers/codes-cleanup";
export { cleanupActionExecutions } from "./helpers/action-executions-cleanup";
export {
  cleanupUsersImports,
  cleanupScimGroupMemberOperations,
} from "./helpers/users-import-cleanup";
export type { UsersImportCleanupParams } from "./helpers/users-import-cleanup";
export {
  advanceUsersImport,
  resumeUsersImports,
} from "./helpers/users-import/process";
export {
  advanceScimGroupMembers,
  resumeScimGroupMemberships,
} from "./helpers/scim/group-members";
export type {
  ResumeScimGroupMembershipsOptions,
  ResumeScimGroupMembershipsResult,
} from "./helpers/scim/group-members";
export type {
  AdvanceOptions,
  AdvanceResult,
  ResumeUsersImportsOptions,
  ResumeUsersImportsResult,
} from "./helpers/users-import/process";
export type { OutboxCleanupParams } from "./helpers/outbox-cleanup";
export type { CodesCleanupParams } from "./helpers/codes-cleanup";
export type { ActionExecutionsCleanupParams } from "./helpers/action-executions-cleanup";
export { createDefaultDestinations } from "./helpers/default-destinations";
export { isSyncedRowId } from "./helpers/synced-rows";
export { withPlatformRowsHidden } from "./helpers/platform-rows";
export type { PlatformRowsOptions } from "./helpers/platform-rows";
export { getExecutorData } from "./helpers/request-data";
export type { CreateDefaultDestinationsConfig } from "./helpers/default-destinations";
export {
  provisionDefaultClients,
  isInteractiveClient,
} from "./helpers/provision-tenant-clients";
export type {
  ProvisionDefaultClientsOptions,
  ProvisionDefaultClientsResult,
  ManagementApiScope,
} from "./helpers/provision-tenant-clients";
export { runOutboxRelay } from "./helpers/run-outbox-relay";
export type { RunOutboxRelayConfig } from "./helpers/run-outbox-relay";
export { runRetention, RetentionSweepError } from "./helpers/run-retention";
export { runDirectorySync } from "./helpers/directory-sync/run-directory-sync";
export {
  DIRECTORY_SYNC_OPERATION_KIND,
  runDirectorySyncOperation,
} from "./helpers/directory-sync/operation";
export type {
  DirectorySyncOperationInput,
  DirectorySyncStepRunner,
  RunDirectorySyncOperationParams,
} from "./helpers/directory-sync/operation";
export type {
  RunDirectorySyncOptions,
  RunDirectorySyncResult,
} from "./helpers/directory-sync/run-directory-sync";
export type {
  RunRetentionConfig,
  RunRetentionResult,
  RetentionSweep,
  RetentionSweepStatus,
  RetentionSweepSwept,
  RetentionSweepSkipped,
  RetentionSweepFailed,
} from "./helpers/run-retention";
export { LogsDestination } from "./helpers/outbox-destinations/logs";
export {
  WebhookDestination,
  type WebhookDestinationOptions,
  type GetServiceToken,
} from "./helpers/outbox-destinations/webhooks";
export { CodeHookDestination } from "./helpers/outbox-destinations/code-hooks";
export { RegistrationFinalizerDestination } from "./helpers/outbox-destinations/registration-finalizer";
export {
  ControlPlaneSyncDestination,
  type ControlPlaneSyncDestinationOptions,
} from "./helpers/outbox-destinations/control-plane-sync";
export {
  PipelineDestination,
  type PipelineDestinationOptions,
  type PipelineRecord,
} from "./helpers/outbox-destinations/pipeline";
export {
  type SyncEvent,
  type SyncEntity,
  type SyncOp,
  CONTROL_PLANE_SYNC_EVENT_PREFIX,
} from "./helpers/control-plane-sync-events";
export {
  createApplySyncEvents,
  type CreateApplySyncEventsOptions,
} from "./routes/proxy-control-plane";
export {
  CONTROL_PLANE_SYNC_SCOPE,
  CONTROL_PLANE_CUSTOM_DOMAINS_SCOPE,
  CONTROL_PLANE_TENANT_MEMBERS_SCOPE,
} from "./routes/proxy-control-plane/scopes";
export {
  createControlPlaneCustomDomainsAdapter,
  CONTROL_PLANE_CUSTOM_DOMAINS_PATH,
  type ControlPlaneCustomDomainsOptions,
} from "./adapters/control-plane-custom-domains";
// Tenant-team self-management (#1137): the backend seam + its two
// implementations, plus the control-plane resource wiring.
export {
  createTenantMembersControlPlaneApp,
  type TenantMembersControlPlaneOptions,
} from "./routes/proxy-control-plane/tenant-members";
export {
  createTenantMembersRoutes,
  type GetTenantMembersBackend,
} from "./routes/management-api/tenant-members";
export {
  createLocalTenantMembersBackend,
  type LocalTenantMembersBackendOptions,
} from "./tenant-members/local-backend";
export {
  createControlPlaneTenantMembersAdapter,
  type ControlPlaneTenantMembersOptions,
} from "./tenant-members/remote-backend";
export {
  CONTROL_PLANE_TENANT_MEMBERS_PATH,
  CONTROL_PLANE_TENANT_MEMBER_REQUESTS_NOTIFY_PATH,
} from "./tenant-members/wire";
// Team-change requests (#1550): what a shard registers and the control plane runs.
export {
  executeTenantMemberRequest,
  tenantMemberRequestPayloadSchemas,
  TenantMemberRequestRejected,
  type AfterTenantMemberRequestRegistered,
  type ExecuteTenantMemberRequestOptions,
  type TenantMemberRequestsConfig,
} from "./tenant-members/requests";
export { createControlPlaneRequestNotifier } from "./tenant-members/request-notifier";
export {
  type TenantMembersBackend,
  type TenantMember,
  type TenantMembersListResult,
  type TenantInvitation,
  type TenantInvitationInput,
  type TenantRole,
  type TenantMembersPageParams,
  TenantMembersNotFoundError,
  TenantOrganizationNotFoundError,
  TenantInvitationNotFoundError,
} from "./tenant-members/types";
export {
  createServiceTokenCore,
  type CreateServiceTokenCoreParams,
  type ServiceTokenResponse,
} from "./helpers/service-token";
// Route control-plane calls over a Cloudflare service binding instead of the
// public edge — see `createControlPlaneClient`'s `fetchImpl`.
export {
  createServiceBindingFetch,
  type ServiceBindingFetcher,
} from "@authhero/proxy";
export {
  createControlPlaneClient,
  type ControlPlaneClient,
  type ControlPlaneClientOptions,
  type ControlPlaneRequest,
  type ControlPlaneResponse,
  type GetControlPlaneToken,
} from "./helpers/control-plane-client";
export {
  wrapProxyAdaptersWithKvPublish,
  backfillProxyHostsToKv,
  type KvPublishOptions,
  type WrappedProxyAdapters,
  type BackfillProxyHostsOptions,
  type BackfillResult,
} from "./routes/proxy-control-plane/kv-publish";
export {
  createWfpTenantHostResolver,
  wrapTenantsAdapterWithWfpKvPublish,
  composeHostResolvers,
  wfpTenantHost,
  isWfpSubdomainSafeTenantId,
  DEFAULT_WFP_DISPATCH_BINDING,
  DEFAULT_WFP_SCRIPT_NAME_TEMPLATE,
  type WfpTenantHostResolverOptions,
  type WfpTenantsKvPublishOptions,
} from "./routes/proxy-control-plane/wfp-tenant-hosts";
export {
  PROXY_RESOLVE_HOST_SCOPE,
  verifyControlPlaneToken,
  isAllowedIssuer,
  type VerifyControlPlaneTokenOptions,
  type VerifyControlPlaneTokenResult,
} from "./routes/proxy-control-plane/verify";
export { addEntityHooks } from "./helpers/entity-hooks-wrapper";
export { seed, MANAGEMENT_API_SCOPES } from "./seed";
export type { SeedOptions, SeedResult } from "./seed";
export {
  syncManagementApi,
  formatSyncManagementApiResult,
  ensureRoleManagementScopes,
  findRoleByName,
  getOrCreateAdminRole,
  DEFAULT_ADMIN_ROLE_NAME,
  SENSITIVE_MANAGEMENT_SCOPES,
} from "./helpers/sync-management-api";
export type {
  SyncManagementApiOptions,
  SyncManagementApiResult,
} from "./helpers/sync-management-api";
// Export middlewares for use by multi-tenancy and other packages
export {
  createAuthMiddleware,
  MANAGEMENT_API_AUDIENCE,
} from "./middlewares/authentication";
export type {
  ManagementAudienceResolver,
  IssuerResolver,
} from "./middlewares/authentication";
export { tenantMiddleware } from "./middlewares/tenant";
export { clientInfoMiddleware } from "./middlewares/client-info";

// Export SAML types and signers for configuration
export type { SamlSigner, SamlSignatureVerifier } from "@authhero/saml/core";
export { HttpSamlSigner } from "@authhero/saml/core";
// LocalSamlSigner and LocalSamlVerifier are available via
// @authhero/saml/local-signer and @authhero/saml/local-verifier (xml-crypto:
// Node.js, or Cloudflare Workers with nodejs_compat).

// Export utilities
export { fetchAll } from "./utils/fetchAll";
export type { FetchAllOptions } from "./utils/fetchAll";
export { deepMergePatch } from "./utils/deep-merge";
export {
  maskTenantSecrets,
  dropMaskedTenantSecrets,
} from "./helpers/tenant-secrets";
export {
  createUserDataEncryption,
  importKeyEncryptionKey,
} from "./helpers/user-data-encryption";
export {
  reencryptStoredSecrets,
  scanStoredSecrets,
  StoredSecretsError,
} from "./helpers/stored-secrets";
export type {
  ReencryptStoredSecretsOptions,
  ReencryptStoredSecretsResult,
  ScanStoredSecretsResult,
  SecretColumnReport,
  SecretRowProblem,
  SecretsCursor,
  SecretsDatabase,
  SqlStatement,
  StoredSecretsOptions,
} from "./helpers/stored-secrets";
export { createTenantKeyEncryptionKeys } from "./helpers/tenant-key-encryption-keys";
export type {
  KeyEncryptionKeyProvider,
  OpenResult,
  SealResult,
  UserDataContext,
  UserDataEncryption,
} from "./helpers/user-data-encryption";

// Export signing-key helpers — the control-plane key selection
// (`-_exists_:tenant_id`) is the single source of truth reused by
// `@authhero/multi-tenancy` when projecting public verify keys into a tenant.
export {
  listControlPlaneKeys,
  resolveSigningKeys,
  resolveSigningKeyMode,
  ensureSigningKey,
} from "./helpers/signing-keys";
export type {
  ResolveSigningKeysOptions,
  EnsureSigningKeyOptions,
  EnsureSigningKeyResult,
} from "./helpers/signing-keys";

// Signing-key certificate authority (x5c chains in the JWKS).
export {
  createLocalCertificateIssuer,
  TENANT_URI_PREFIX,
  CONTROL_PLANE_URI,
  DEFAULT_CA_CERT_VALIDITY_DAYS,
} from "./helpers/signing-certificate-authority";
export {
  renewSigningCertificates,
  SigningCertificateRenewalError,
} from "./helpers/renew-signing-certificates";
export type {
  RenewSigningCertificatesConfig,
  RenewSigningCertificatesResult,
} from "./helpers/renew-signing-certificates";
export {
  createHttpCertificateIssuer,
  createCertificateIssuerApp,
} from "./helpers/http-certificate-issuer";
export type {
  HttpCertificateIssuerOptions,
  CertificateIssuerAppOptions,
} from "./helpers/http-certificate-issuer";
export type {
  CertificateIssuer,
  SigningCertificateRequest,
  SigningCertificateAuthority,
  LocalCertificateIssuerOptions,
} from "./helpers/signing-certificate-authority";

// Export constants
export { USERNAME_PASSWORD_PROVIDER } from "./constants";

// Export pre-defined hooks library
export * as preDefinedHooks from "./hooks/pre-defined";
export type { EnsureUsernameOptions } from "./hooks/pre-defined";

// Export code executor implementations
export { LocalCodeExecutor } from "./hooks/code-executor/local";

i18next.init({
  supportedLngs: ["en", "it", "nb", "sv", "pl", "cs", "fi", "da"],
  fallbackLng: "en",
  resources: {
    en: { translation: en },
    it: { translation: it },
    nb: { translation: nb },
    sv: { translation: sv },
    pl: { translation: pl },
    cs: { translation: cs },
    fi: { translation: fi },
    da: { translation: da },
  },
});

export function init(config: AuthHeroConfig) {
  const app = new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>();

  // Register error handler BEFORE routes so it can catch all errors
  // This ensures HTTPException errors (like 403 Forbidden) are returned with
  // the correct status code instead of being swallowed as 500 errors
  app.onError((err, ctx) => {
    if (err instanceof HTTPException) {
      return err.getResponse();
    }
    console.error(err);
    return ctx.json({ message: "Internal Server Error" }, 500);
  });

  app.use("*", applyConfigMiddleware(config));

  // Setup wizard — must be mounted before auth middleware and other routes
  const setupApp = createSetupApp(config);
  app.route("/setup", setupApp);

  app.get("/", async (ctx: Context) => {
    // Redirect to setup wizard if no tenants exist (first run)
    const { tenants } = await ctx.env.data.tenants.list();
    if (tenants.length === 0) {
      return ctx.redirect("/setup");
    }

    return ctx.json({
      name: "authhero",
    });
  });

  app.get("/robots.txt", (ctx: Context) => {
    return ctx.text("User-agent: *\nDisallow: /", 200, {
      "content-type": "text/plain; charset=utf-8",
    });
  });

  const managementApp = createManagementApi(config);
  app.route("/api/v2", managementApp);

  if (config.proxyControlPlane) {
    app.route(
      "/api/v2/proxy/control-plane",
      createProxyControlPlaneApp(config.proxyControlPlane),
    );
  }

  app.route("/assets", createAssetsApp(config));

  // Widget assets: /widget/*, /widget/client.js and the /u/widget/* alias.
  app.route("/", createWidgetAssetRoutes(config));

  const u2App = createU2App(config);
  // The universal login. Registered after the widget routes, so /u/widget/*
  // keeps going to the widget bundle.
  app.route(LOGIN_BASE_PATH, u2App);
  // Deprecated: /u2 serves the same pages, without redirecting, so that flows,
  // links and tickets that already point there still complete.
  app.route(LEGACY_LOGIN_BASE_PATH, u2App);

  const samlApp = createSamlpApi(config);
  app.route("/samlp", samlApp);

  // SCIM 2.0 inbound provisioning (#1191), mounted per connection only when
  // the SCIM adapters are wired.
  let scimApp: ReturnType<typeof createScimApi> | undefined;
  if (
    config.dataAdapter.scimConfigurations &&
    config.dataAdapter.scimTokens &&
    config.dataAdapter.scimExternalIds
  ) {
    scimApp = createScimApi(config);
    app.route("/scim/v2/connections/:connection_id", scimApp);
  }

  // Management API MCP server (POST /mcp + RFC 9728 metadata), opt-in.
  if (config.mcp) {
    app.route("/", createMcpApp(config.mcp, app));
  }

  const oauthApp = createOauthApi(config);
  app.route("/", oauthApp);

  // Admin UI static file serving
  if (config.adminHandler || config.adminIndexHtml) {
    if (config.adminHandler) {
      app.get("/admin/assets/*", config.adminHandler);
      app.get("/admin/manifest.json", config.adminHandler);
      app.get("/admin/favicon.ico", config.adminHandler);
    }
    if (config.adminIndexHtml) {
      const html = config.adminIndexHtml;
      app.get("/admin/*", (c) => c.html(html));
      app.get("/admin", (c) => c.html(html));
    }
  }

  return {
    app,
    managementApp,
    oauthApp,
    samlApp,
    u2App,
    // Undefined when the deployment did not wire the SCIM adapters.
    scimApp,
    createX509Certificate,
  };
}
