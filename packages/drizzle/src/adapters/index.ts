import { sql } from "drizzle-orm";
import { DataAdapters } from "@authhero/adapter-interfaces";
import { createActionsAdapter } from "./actions";
import { createActionExecutionsAdapter } from "./actionExecutions";
import { createActionVersionsAdapter } from "./actionVersions";
import { createBrandingAdapter } from "./branding";
import { createClientsAdapter } from "./clients";
import { createClientConnectionsAdapter } from "./clientConnections";
import { createClientGrantsAdapter } from "./clientGrants";
import { createClientRegistrationTokensAdapter } from "./clientRegistrationTokens";
import { createDeviceCodesAdapter } from "./deviceCodes";
import { createTenantMemberRequestsAdapter } from "./tenantMemberRequests";
import { createCodesAdapter } from "./codes";
import { createConnectionsAdapter } from "./connections";
import { createCustomDomainsAdapter } from "./customDomains";
import { createCustomTextAdapter } from "./customText";
import { createEmailProvidersAdapter } from "./emailProviders";
import { createEmailTemplatesAdapter } from "./emailTemplates";
import { createFlowsAdapter } from "./flows";
import { createFormsAdapter } from "./forms";
import { createGrantsAdapter } from "./grants";
import { createHookCodeAdapter } from "./hookCode";
import { createHooksAdapter } from "./hooks";
import { createInvitesAdapter } from "./invites";
import { createKeysAdapter } from "./keys";
import { createLoginSessionsAdapter } from "./loginSessions";
import { createLogsAdapter } from "./logs";
import { createAuthenticationMethodsAdapter } from "./authenticationMethods";
import { createOrganizationsAdapter } from "./organizations";
import { createOrganizationConnectionsAdapter } from "./organizationConnections";
import { createLogStreamsAdapter } from "./logStreams";
import { createMigrationSourcesAdapter } from "./migrationSources";
import { createPasswordsAdapter } from "./passwords";
import { createPromptSettingsAdapter } from "./promptSettings";
import { createPromptPartialsAdapter } from "./promptPartials";
import { createProxyRoutesAdapter } from "./proxyRoutes";
import { createTokenExchangeProfilesAdapter } from "./tokenExchangeProfiles";
import {
  createSelfServiceProfilesAdapter,
  createSsoAccessTicketsAdapter,
} from "./selfServiceSso";
import {
  createScimConfigurationsAdapter,
  createScimTokensAdapter,
  createScimExternalIdsAdapter,
} from "./scim";
import { createDirectoryProvisioningsAdapter } from "./directoryProvisionings";
import { createRefreshTokensAdapter } from "./refreshTokens";
import { createResourceServersAdapter } from "./resourceServers";
import { createRolePermissionsAdapter } from "./rolePermissions";
import { createUserPermissionsAdapter } from "./userPermissions";
import { createRolesAdapter } from "./roles";
import {
  createGroupsAdapter,
  createUserGroupsAdapter,
  createGroupRolesAdapter,
} from "./groups";
import { createSessionsAdapter } from "./sessions";
import { createTenantsAdapter } from "./tenants";
import { createThemesAdapter } from "./themes";
import { createUniversalLoginTemplatesAdapter } from "./universalLoginTemplates";
import { createUsersAdapter } from "./users";
import { createUserActivityAdapter } from "./userActivity";
import { createUserRolesAdapter } from "./userRoles";
import { createUserOrganizationsAdapter } from "./userOrganizations";
import { createStatsAdapter } from "./stats";
import { createAnalyticsAdapter } from "./analytics";
import { createOutboxAdapter } from "./outbox";
import { createSessionCleanup } from "./cleanup";
import { createTenantOperationsAdapter } from "./tenantOperations";
import { createTenantOperationRowsAdapter } from "./tenantOperationRows";
import { createTenantOperationEventsAdapter } from "./tenantOperationEvents";
import { createRolloutsAdapter } from "./rollouts";
import {
  assertTransactionOpen,
  bindToScope,
  hasBatch,
  isBoundToTransaction,
  queueDirectWrites,
  runControl,
  runExclusive,
  runInChildScope,
  settleChildren,
} from "./atomic";
import type { DrizzleDb } from "./types";

export interface CreateAdaptersOptions {
  useTransactions?: boolean;
  /**
   * Wire the control-plane-only adapters (tenantOperations,
   * tenantOperationEvents, rollouts — issue #1026). Requires the
   * `drizzle-control-plane/` migration set to have been applied. Leave
   * unset on WFP tenant workers, whose D1s only carry the core schema —
   * the adapters' presence is also what mounts the operations management
   * routes.
   */
  controlPlane?: boolean;
}

export default function createAdapters(
  connection: DrizzleDb,
  databaseOptions: CreateAdaptersOptions = { useTransactions: true },
): DataAdapters {
  // Every adapter below gets this view, so none can write into another
  // request's open transaction on better-sqlite3. On D1 it is `connection`.
  const db = queueDirectWrites(connection);
  // Individual adapter factories use loose types internally for pragmatism.
  // The assembled object satisfies DataAdapters at the structural level.
  const adapters = {
    actions: createActionsAdapter(db),
    actionExecutions: createActionExecutionsAdapter(db),
    actionVersions: createActionVersionsAdapter(db),
    branding: createBrandingAdapter(db),
    clients: createClientsAdapter(db),
    clientConnections: createClientConnectionsAdapter(db),
    clientGrants: createClientGrantsAdapter(db),
    clientRegistrationTokens: createClientRegistrationTokensAdapter(db),
    deviceCodes: createDeviceCodesAdapter(db),
    tenantMemberRequests: createTenantMemberRequestsAdapter(db),
    codes: createCodesAdapter(db),
    connections: createConnectionsAdapter(db),
    customDomains: createCustomDomainsAdapter(db),
    customText: createCustomTextAdapter(db),
    emailProviders: createEmailProvidersAdapter(db),
    emailTemplates: createEmailTemplatesAdapter(db),
    flows: createFlowsAdapter(db),
    forms: createFormsAdapter(db),
    grants: createGrantsAdapter(db),
    hookCode: createHookCodeAdapter(db),
    hooks: createHooksAdapter(db),
    invites: createInvitesAdapter(db),
    keys: createKeysAdapter(db),
    loginSessions: createLoginSessionsAdapter(db),
    logs: createLogsAdapter(db),
    logStreams: createLogStreamsAdapter(db),
    migrationSources: createMigrationSourcesAdapter(db),
    authenticationMethods: createAuthenticationMethodsAdapter(db),
    organizations: createOrganizationsAdapter(db),
    organizationConnections: createOrganizationConnectionsAdapter(db),
    passwords: createPasswordsAdapter(db),
    promptSettings: createPromptSettingsAdapter(db),
    promptPartials: createPromptPartialsAdapter(db),
    proxyRoutes: createProxyRoutesAdapter(db),
    scimConfigurations: createScimConfigurationsAdapter(db),
    scimTokens: createScimTokensAdapter(db),
    scimExternalIds: createScimExternalIdsAdapter(db),
    directoryProvisionings: createDirectoryProvisioningsAdapter(db),
    refreshTokens: createRefreshTokensAdapter(db),
    resourceServers: createResourceServersAdapter(db),
    rolePermissions: createRolePermissionsAdapter(db),
    userPermissions: createUserPermissionsAdapter(db),
    roles: createRolesAdapter(db),
    groups: createGroupsAdapter(db),
    userGroups: createUserGroupsAdapter(db),
    groupRoles: createGroupRolesAdapter(db),
    sessions: createSessionsAdapter(db),
    sessionCleanup: createSessionCleanup(db),
    tenants: createTenantsAdapter(db),
    tokenExchangeProfiles: createTokenExchangeProfilesAdapter(db),
    selfServiceProfiles: createSelfServiceProfilesAdapter(db),
    ssoAccessTickets: createSsoAccessTicketsAdapter(db),
    ...(databaseOptions.controlPlane
      ? {
          tenantOperations: createTenantOperationsAdapter(db),
          tenantOperationEvents: createTenantOperationEventsAdapter(db),
          tenantOperationRows: createTenantOperationRowsAdapter(db),
          rollouts: createRolloutsAdapter(db),
        }
      : {}),
    themes: createThemesAdapter(db),
    universalLoginTemplates: createUniversalLoginTemplatesAdapter(db),
    users: createUsersAdapter(db),
    userActivity: createUserActivityAdapter(db),
    userRoles: createUserRolesAdapter(db),
    userOrganizations: createUserOrganizationsAdapter(db),
    stats: createStatsAdapter(db),
    analytics: createAnalyticsAdapter(db),
    outbox: createOutboxAdapter(db),
    async transaction<T>(
      fn: (trxAdapters: DataAdapters) => Promise<T>,
    ): Promise<T> {
      if (databaseOptions.useTransactions === false) {
        return fn(adapters);
      }
      // D1 rejects interactive BEGIN/COMMIT outright, and an arbitrary async
      // callback can't be expressed as a db.batch(). On batch-capable (D1)
      // drivers we therefore run the callback directly, non-atomically — the
      // same as useTransactions: false. Multi-statement writes inside the
      // individual adapters stay atomic via runAtomic's batch path.
      if (hasBatch(db)) {
        return fn(adapters);
      }
      // A transaction() called through the adapters of the open transaction
      // joins it: SQLite can't start a transaction within a transaction. It
      // runs as a child scope behind a SAVEPOINT, so it is all-or-nothing and
      // can't overlap a sibling's savepoint. Its callback gets adapters bound
      // to the child scope, so calls made through them nest under it.
      // Adapters of a transaction that has already finished must not start a
      // new, unrelated transaction on their own.
      if (isBoundToTransaction(db)) {
        assertTransactionOpen(db);
        return runInChildScope(db, (childDb) =>
          fn(createAdapters(childDb, databaseOptions)),
        );
      }
      // Sync drivers (better-sqlite3): manual BEGIN/COMMIT/ROLLBACK so we can
      // properly await the async callback before deciding whether to commit
      // or roll back. Drizzle's built-in db.transaction() runs the callback
      // synchronously there, which means async throws don't trigger rollback.
      // The connection is shared, so wait for any other open transaction
      // first, and give the callback adapters bound to this transaction's
      // root scope so only its own work can join it.
      return runExclusive(db, async (scope) => {
        const trxAdapters = createAdapters(
          bindToScope(db, scope),
          databaseOptions,
        );
        await runControl(db, sql`BEGIN`);
        let result: T;
        try {
          result = await fn(trxAdapters);
        } catch (e) {
          // Nested work the callback started but didn't await is still
          // running; let it finish inside the transaction before rolling it
          // all back, so none of it can continue on its own afterwards.
          await settleChildren(scope);
          scope.closed = true;
          await runControl(db, sql`ROLLBACK`);
          throw e;
        }
        await settleChildren(scope);
        scope.closed = true;
        try {
          await runControl(db, sql`COMMIT`);
        } catch (e) {
          await runControl(db, sql`ROLLBACK`);
          throw e;
        }
        return result;
      });
    },
  } as unknown as DataAdapters;
  return adapters;
}
