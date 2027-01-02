import { ActionsAdapter } from "./Actions";
import { ActionExecutionsAdapter } from "./ActionExecutions";
import { ActionVersionsAdapter } from "./ActionVersions";
import { FlowsAdapter } from "./Flows";
import { CacheAdapter } from "./Cache";
import { ClientsAdapter } from "./Clients";
import { ClientConnectionsAdapter } from "./ClientConnections";
import { ClientGrantsAdapter } from "./ClientGrants";
import { ClientRegistrationTokensAdapter } from "./ClientRegistrationTokens";
import { CodesAdapter } from "./Codes";
import { DeviceCodesAdapter } from "./DeviceCodes";
export type { DeviceCodesAdapter } from "./DeviceCodes";
import { PasswordsAdapter } from "./Passwords";
import { SessionsAdapter } from "./Sessions";
import { TenantsDataAdapter } from "./Tenants";
import { UserDataAdapter } from "./Users";
import { LogsDataAdapter } from "./Logs";
import { LogStreamsAdapter } from "./LogStreams";
import { MigrationSourcesAdapter } from "./MigrationSources";
import { ConnectionsAdapter } from "./Connections";
import { CustomDomainsAdapter } from "./CustomDomains";
import { KeysAdapter } from "./Keys";
import { BrandingAdapter } from "./Branding";
import { HooksAdapter } from "./Hooks";
import type { Hook } from "../types/Hook";
import { HookCodeAdapter } from "./HookCode";
import { ThemesAdapter } from "./Themes";
import { LoginSessionsAdapter } from "./LoginSessions";
import { PromptSettingsAdapter } from "./PromptSettings";
import { ProxyRoutesAdapter } from "./ProxyRoutes";
import { TokenExchangeProfilesAdapter } from "./TokenExchangeProfiles";
import {
  SelfServiceProfilesAdapter,
  SsoAccessTicketsAdapter,
} from "./SelfServiceSso";
import { ScimConfigurationsAdapter } from "./ScimConfigurations";
import { ScimTokensAdapter } from "./ScimTokens";
import { ScimExternalIdsAdapter } from "./ScimExternalIds";
import { DirectoryProvisioningsAdapter } from "./DirectoryProvisionings";
import { EmailProvidersAdapter } from "./EmailProviders";
import { EmailTemplatesAdapter } from "./EmailTemplates";
import { RefreshTokensAdapter } from "./RefreshTokens";
import { FormsAdapter } from "./Forms";
import { ResourceServersAdapter } from "./ResourceServers";
import { RolePermissionsAdapter } from "./RolePermissions";
import { GrantsAdapter } from "./Grants";
import { UserActivityAdapter } from "./UserActivity";
import { UserPermissionsAdapter } from "./UserPermissions";
import { RolesAdapter } from "./Roles";
import { GroupsAdapter } from "./Groups";
import { UserGroupsAdapter } from "./UserGroups";
import { GroupRolesAdapter } from "./GroupRoles";
import { UserRolesAdapter } from "./UserRoles";
import { OrganizationsAdapter } from "./Organizations";
import { OrganizationConnectionsAdapter } from "./OrganizationConnections";
import { UserOrganizationsAdapter } from "./UserOrganizations";
import { InvitesAdapter } from "./Invites";
import { GeoAdapter } from "./Geo";
import { StorageAdapter } from "./Storage";
import { AuthenticationMethodsAdapter } from "./AuthenticationMethods";
import { StatsAdapter } from "./Stats";
import { AnalyticsAdapter } from "./Analytics";
import { UniversalLoginTemplatesAdapter } from "./UniversalLoginTemplates";
import { CustomTextAdapter } from "./CustomText";
import { PromptPartialsAdapter } from "./PromptPartials";
import { EmailServiceAdapter } from "./EmailService";
import { SmsServiceAdapter } from "./SmsService";
import { OutboxAdapter } from "./Outbox";
import { RateLimitAdapter } from "./RateLimit";
import { TenantOperationsAdapter } from "./TenantOperations";
import { TenantOperationEventsAdapter } from "./TenantOperationEvents";
import { TenantOperationRowsAdapter } from "./TenantOperationRows";
import { RolloutsAdapter } from "./Rollouts";
import { TenantMemberRequestsAdapter } from "./TenantMemberRequests";

/**
 * Parameters for cleaning up expired sessions
 */
export interface SessionCleanupParams {
  /** Optional tenant ID to scope cleanup to a specific tenant */
  tenant_id?: string;
  /** Optional user ID to scope cleanup to a specific user */
  user_id?: string;
}

export interface TransactionOptions {
  /**
   * Lets an adapter run the callback again, in a new transaction, when the
   * database rolled it back because of other transactions' locks (a deadlock
   * on MySQL). Set it only when the callback can run more than once: whatever
   * it does outside of the database, such as sending an email, calling a hook
   * or writing a log, would happen again. Adapters may ignore it.
   */
  retryLockConflicts?: boolean;
}

export interface DataAdapters {
  actions: ActionsAdapter;
  actionExecutions: ActionExecutionsAdapter;
  actionVersions: ActionVersionsAdapter;
  branding: BrandingAdapter;
  cache?: CacheAdapter;
  clients: ClientsAdapter;
  clientConnections: ClientConnectionsAdapter;
  clientGrants: ClientGrantsAdapter;
  clientRegistrationTokens?: ClientRegistrationTokensAdapter;
  codes: CodesAdapter;
  /** Optional RFC 8628 storage. Enables the device authorization grant. */
  deviceCodes?: DeviceCodesAdapter;
  connections: ConnectionsAdapter;
  customDomains: CustomDomainsAdapter;
  emailProviders: EmailProvidersAdapter;
  emailTemplates: EmailTemplatesAdapter;
  flows: FlowsAdapter;
  forms: FormsAdapter;
  geo?: GeoAdapter;
  /**
   * Optional object storage for tenant branding uploads. When undefined the
   * upload endpoint is not available (501) and branding URLs stay external.
   */
  storage?: StorageAdapter;
  hookCode: HookCodeAdapter;
  hooks: HooksAdapter;
  invites: InvitesAdapter;
  keys: KeysAdapter;
  loginSessions: LoginSessionsAdapter;
  logs: LogsDataAdapter;
  logStreams?: LogStreamsAdapter;
  /**
   * Optional tenant-level migration sources for lazy refresh-token re-mint
   * against upstream IdPs (Auth0, Cognito, Okta, generic OIDC). When unset,
   * unrecognized refresh tokens fail with `invalid_grant` as usual.
   */
  migrationSources?: MigrationSourcesAdapter;
  passwords: PasswordsAdapter;
  promptSettings: PromptSettingsAdapter;
  /** Optional tenant-level storage for Auth0-compatible prompt partials. */
  promptPartials?: PromptPartialsAdapter;
  /**
   * Optional adapter for managing reverse-proxy route configuration per tenant.
   * When set, AuthHero mounts the `/api/v2/proxy-routes` management API. A
   * separate proxy worker (see `@authhero/proxy`) reads the same data either
   * directly from the database or by calling this management API.
   */
  proxyRoutes?: ProxyRoutesAdapter;
  /**
   * Optional SCIM 2.0 inbound-provisioning adapters (issue #1191). When all
   * three are set, AuthHero exposes the SCIM configuration management API and
   * (Phase 2) the `/scim/v2` provisioning endpoints. `scimConfigurations`
   * holds one config per connection, `scimTokens` the hashed bearer tokens,
   * and `scimExternalIds` the IdP `externalId` → `user_id` lookup table.
   */
  scimConfigurations?: ScimConfigurationsAdapter;
  scimTokens?: ScimTokensAdapter;
  scimExternalIds?: ScimExternalIdsAdapter;
  /**
   * Optional directory sync: the configuration and progress of connections
   * whose users and groups AuthHero fetches from the identity provider. Needs
   * `scimExternalIds` with its optional methods. When set, the
   * `directory-provisioning` management API is mounted and the host has to
   * call `runDirectorySync` from a cron.
   */
  directoryProvisionings?: DirectoryProvisioningsAdapter;
  refreshTokens: RefreshTokensAdapter;
  resourceServers: ResourceServersAdapter;
  rolePermissions: RolePermissionsAdapter;
  /**
   * Optional store for per-(user, client) OAuth grants. When set,
   * third-party clients (`is_first_party=false`) must have a grant
   * covering the requested non-basic scopes; without it, silent auth returns
   * `consent_required` and interactive auth redirects to the consent screen.
   * When undefined, the consent gate fails closed for third-party clients —
   * deployments that don't ship this adapter effectively can't run third-party
   * clients through the standard authorize flow.
   *
   * Auth0 parity: surfaced as `/api/v2/grants` (distinct from M2M
   * `/api/v2/client-grants`, which is `clientGrants` above).
   */
  grants?: GrantsAdapter;
  /**
   * Optional write-often per-user activity counters (last_login, last_ip,
   * login_count, …) split out of the `users` row (issue #1003). When set, the
   * login flow double-writes these alongside the legacy `users` columns during
   * the expand/contract migration. When undefined, only the legacy columns are
   * written.
   */
  userActivity?: UserActivityAdapter;
  userPermissions: UserPermissionsAdapter;
  roles: RolesAdapter;
  /**
   * Optional user groups (#1883): groups, their members and the roles
   * assigned to them. Members inherit the group's roles in tokens. When the
   * three are not all set, the group management routes answer 501 and token
   * issuance ignores groups.
   */
  groups?: GroupsAdapter;
  userGroups?: UserGroupsAdapter;
  groupRoles?: GroupRolesAdapter;
  sessions: SessionsAdapter;
  stats?: StatsAdapter;
  /**
   * Optional richer analytics surface, exposed via `/api/v2/analytics/*`.
   * Returns ClickHouse-style `{ meta, data }` responses with filtering and
   * grouping. Unlike `stats`, this is not Auth0 wire-compatible.
   */
  analytics?: AnalyticsAdapter;
  tenants: TenantsDataAdapter;
  /**
   * Optional Custom Token Exchange profiles (issue #1417). When set, the
   * `/api/v2/token-exchange-profiles` management API is mounted and the
   * token-exchange grant accepts customer-defined `subject_token_type`s.
   */
  tokenExchangeProfiles?: TokenExchangeProfilesAdapter;
  /**
   * Optional Self-Service SSO storage (issue #1763): profiles with their
   * custom text, and SSO access tickets (stored hashed). When both are set,
   * the `/api/v2/self-service-profiles` management API is mounted. The email
   * domains of a self-service connection live on the connection itself
   * (`connection.self_service.domains`).
   */
  selfServiceProfiles?: SelfServiceProfilesAdapter;
  ssoAccessTickets?: SsoAccessTicketsAdapter;
  /**
   * Optional control-plane log of durable tenant lifecycle operations
   * (provision / seed / upgrade / backup / deprovision — issue #1026).
   * The tenant row's provisioning fields remain the current-state snapshot;
   * these rows are the append-only history explaining how it got there.
   * When set (together with `tenantOperationEvents`), AuthHero mounts the
   * `/api/v2/operations` and `/api/v2/tenants/:id/operations` management
   * routes and lifecycle hooks record every provision run.
   */
  tenantOperations?: TenantOperationsAdapter;
  /** Per-step history rows for `tenantOperations`; append-only. */
  tenantOperationEvents?: TenantOperationEventsAdapter;
  /**
   * Per-item checkpoints for batch operations (issue #1325). Required for
   * the Auth0-compatible `POST /api/v2/jobs/users-imports` endpoints —
   * without it, batch imports cannot be staged or resumed.
   */
  tenantOperationRows?: TenantOperationRowsAdapter;
  /**
   * Optional fleet rollout records (issue #1026). Phase 1 ships the table
   * and CRUD only; the wave/canary coordinator and routes come later.
   */
  rollouts?: RolloutsAdapter;
  /**
   * Optional team-change requests of a tenant, kept in the tenant's own
   * database (issue #1550). A shard registers a request here and the control
   * plane writes the outcome back.
   */
  tenantMemberRequests?: TenantMemberRequestsAdapter;
  themes: ThemesAdapter;
  universalLoginTemplates: UniversalLoginTemplatesAdapter;
  customText: CustomTextAdapter;
  users: UserDataAdapter;
  userRoles: UserRolesAdapter;
  organizations: OrganizationsAdapter;
  organizationConnections: OrganizationConnectionsAdapter;
  authenticationMethods: AuthenticationMethodsAdapter;
  userOrganizations: UserOrganizationsAdapter;
  emailService?: EmailServiceAdapter;
  smsService?: SmsServiceAdapter;
  /** Optional outbox adapter for transactional audit event capture */
  outbox?: OutboxAdapter;
  /**
   * Optional rate-limit adapter for short-window abuse protection
   * (e.g. backed by the Cloudflare Workers Rate Limiter binding).
   * Auth flows treat this as opt-in: when undefined, no extra
   * throttling is applied.
   */
  rateLimit?: RateLimitAdapter;
  /**
   * Execute a callback within a database transaction.
   * The callback receives a set of adapters scoped to the transaction.
   * If the callback throws, the transaction is rolled back.
   */
  transaction<T>(
    fn: (trxAdapters: DataAdapters) => Promise<T>,
    options?: TransactionOptions,
  ): Promise<T>;
  /**
   * Optional session cleanup function.
   * Cleans up expired login_sessions, sessions, and refresh_tokens.
   * Can be scoped to a specific tenant and/or user.
   */
  sessionCleanup?: (params?: SessionCleanupParams) => Promise<void>;
  /**
   * Multi-tenancy configuration set by withRuntimeFallback.
   * Used by the tenants route for access control and by runtime helpers
   * (e.g. `getEnrichedClient`) to decide which control plane to inherit from.
   */
  multiTenancyConfig?: {
    controlPlaneTenantId?: string;
    controlPlaneClientId?: string;
    /**
     * Per-tenant override for runtime inheritance lookups. When defined,
     * runtime helpers must consult it for the tenant being read instead of
     * relying on the static `controlPlaneTenantId` / `controlPlaneClientId`.
     * Return `undefined` to opt that tenant out of inheritance.
     *
     * Access control, sync direction, and tenant management routing always
     * use the static `controlPlaneTenantId` and are not affected by this
     * resolver.
     */
    resolveControlPlane?: (params: {
      tenant_id: string;
    }) =>
      | { tenantId: string; clientId?: string }
      | undefined
      | Promise<{ tenantId: string; clientId?: string } | undefined>;
    /**
     * Tells whether `tenant_id` gets this hook from its control plane at read
     * time, and from which tenant. The code hook executor then loads the
     * action or hook code (and its secrets) from that tenant instead of the
     * tenant the hook runs for.
     *
     * Must be answered from the stored rows, never from the hook that is about
     * to run: a tenant can create a hook with any `hook_id` and `code_id`.
     * Returns `undefined` for the tenant's own hooks, and for tenants that do
     * not inherit (opted out, synced, or the control plane itself).
     */
    resolveInheritedHook?: (params: {
      tenant_id: string;
      hook_id: string;
      code_id: string;
      trigger_id: string;
    }) => Promise<{ tenantId: string } | undefined>;
    /**
     * Set on a management adapter, whose `hooks` hold only the tenant's own
     * rows. Code hooks that run because of a management write are listed through
     * this instead, so inherited ones run too. Never use it to answer a
     * management read.
     */
    executorHooks?: Pick<HooksAdapter, "list">;
    /**
     * Every code hook `tenant_id` could inherit from its control plane at read
     * time, read from the control plane alone. `executorHooks` joins a page of
     * the tenant's hooks with a page of the inherited ones, so it cannot be
     * read to the end reliably.
     */
    listInheritedHooks?: (tenant_id: string) => Promise<Hook[]>;
  };
}

export * from "./Actions";
export * from "./ActionExecutions";
export * from "./ActionVersions";
export * from "./Flows";
export * from "./Cache";
export * from "./Clients";
export * from "./PromptPartials";
export * from "./ClientConnections";
export * from "./ClientGrants";
export * from "./ClientRegistrationTokens";
export * from "./Keys";
export * from "./RolePermissions";
export * from "./Groups";
export * from "./UserGroups";
export * from "./GroupRoles";
export * from "./UserPermissions";
export * from "./UserRoles";
export * from "./Organizations";
export * from "./OrganizationConnections";
export * from "./UserOrganizations";
export * from "./Invites";
export * from "./Geo";
export * from "./Stats";
export * from "./Analytics";
export * from "./UniversalLoginTemplates";
export * from "./CustomText";
export * from "./AuthenticationMethods";
export * from "./LogStreams";
export * from "./MigrationSources";
export * from "./EmailService";
export * from "./SmsService";
export * from "./Outbox";
export * from "./RateLimit";
export * from "./HookCode";
export * from "./CodeExecutor";
export * from "./RefreshTokens";
export * from "./Branding";
export * from "./Codes";
export * from "./Connections";
export * from "./CustomDomains";
export * from "./EmailProviders";
export * from "./EmailTemplates";
export * from "./Forms";
export * from "./Hooks";
export * from "./LoginSessions";
export * from "./Logs";
export * from "./Passwords";
export * from "./PromptSettings";
export * from "./ProxyRoutes";
export * from "./TokenExchangeProfiles";
export * from "./SelfServiceSso";
export * from "./ScimConfigurations";
export * from "./ScimTokens";
export * from "./ScimExternalIds";
export * from "./DirectoryProvisionings";
export * from "./ResourceServers";
export * from "./Roles";
export * from "./Sessions";
export * from "./TenantSettings";
export * from "./Tenants";
export * from "./Themes";
export * from "./Grants";
export * from "./UserActivity";
export * from "./Users";
export * from "./TenantOperations";
export * from "./TenantOperationEvents";
export * from "./TenantOperationRows";
export * from "./Rollouts";
export * from "./ActionCodeGenerator";
export * from "./TenantMemberRequests";
export * from "./Storage";
export * from "./ErasureStorage";
