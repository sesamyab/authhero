import {
  DATABASE_CONNECTION_STRATEGY,
  DataAdapters,
  Strategy,
  escapeLuceneValue,
} from "@authhero/adapter-interfaces";
import { createX509Certificate } from "./utils/encryption";
import { userIdGenerate } from "./utils/user-id";
import { nanoid } from "nanoid";
import { hashPassword } from "./helpers/password-policy";
import { provisionDefaultClients } from "./helpers/provision-tenant-clients";
import {
  DEFAULT_ADMIN_ROLE_NAME,
  findManagementApi,
  findRoleByName,
  formatSyncManagementApiResult,
  syncManagementApi,
} from "./helpers/sync-management-api";
import { MANAGEMENT_API_SCOPES } from "./management-api-scopes";
import { USERNAME_PASSWORD_PROVIDER } from "./constants";

export { MANAGEMENT_API_SCOPES };

export interface SeedOptions {
  /**
   * The admin user's username
   */
  adminUsername: string;
  /**
   * The admin user's email address (optional)
   */
  adminEmail?: string;
  /**
   * The admin user's password (will be hashed with bcrypt)
   */
  adminPassword: string;
  /**
   * The tenant ID to create (defaults to "control_plane")
   */
  tenantId?: string;
  /**
   * The tenant name (defaults to "Control Plane")
   */
  tenantName?: string;
  /**
   * The audience URL for the tenant.
   * For the main/management tenant, defaults to `urn:authhero:management`.
   */
  audience?: string;
  /**
   * Whether this is the control plane tenant (the main management tenant).
   * If true, the audience will default to `urn:authhero:management`.
   * @default true
   */
  isControlPlane?: boolean;
  /**
   * The default client ID (defaults to "default")
   */
  clientId?: string;
  /**
   * Callback URLs for the default client
   */
  callbacks?: string[];
  /**
   * Allowed logout URLs for the default client
   */
  allowedLogoutUrls?: string[];
  /**
   * Whether to log progress (defaults to true)
   */
  debug?: boolean;
  /**
   * The issuer URL (used to construct the Management API identifier)
   */
  issuer?: string;
  /**
   * Whether to create the "API Explorer Application" machine-to-machine client
   * authorized against the Management API. Set to `false` to skip it.
   * @default true
   */
  createManagementClient?: boolean;
}

export interface SeedResult {
  tenantId: string;
  userId: string;
  username: string;
  clientId: string;
  clientSecret: string;
}

function originOf(issuer: string): string | undefined {
  try {
    return new URL(issuer).origin;
  } catch {
    return undefined;
  }
}

/**
 * Seed the AuthHero database with initial data.
 * Creates a default tenant, admin user, password connection, and default client.
 *
 * @example
 * ```ts
 * import { seed } from "authhero";
 * import createAdapters from "@authhero/kysely-adapter";
 *
 * const adapters = createAdapters(db);
 *
 * await seed(adapters, {
 *   adminUsername: "admin",
 *   adminPassword: "admin",
 * });
 * ```
 */
export async function seed(
  adapters: DataAdapters,
  options: SeedOptions,
): Promise<SeedResult> {
  const {
    adminUsername,
    adminEmail,
    adminPassword,
    tenantId = "control_plane",
    tenantName = "Control Plane",
    isControlPlane = true,
    clientId = "default",
    debug = true,
  } = options;

  // The server's own origin, from the issuer. The admin UI is served from the
  // same origin as the server it manages and signs in against it, so the
  // default client has to allow it; otherwise `/admin` stops at
  // "redirect_uri not allowed" on any deployed host. Additive: the fixed
  // defaults below stay, and explicit `callbacks` / `allowedLogoutUrls` win.
  const issuerOrigin = options.issuer ? originOf(options.issuer) : undefined;
  const callbacks = options.callbacks ?? [
    "https://manage.authhero.net/auth-callback",
    "https://local.authhero.net/auth-callback",
    "https://localhost:5173/auth-callback",
    "http://localhost:3000/auth-callback",
    "http://localhost:3000/admin/auth-callback",
    ...(issuerOrigin
      ? [`${issuerOrigin}/auth-callback`, `${issuerOrigin}/admin/auth-callback`]
      : []),
  ];
  const allowedLogoutUrls = options.allowedLogoutUrls ?? [
    "https://manage.authhero.net",
    "https://local.authhero.net",
    "http://localhost:5173",
    "http://localhost:3000",
    ...(issuerOrigin ? [issuerOrigin, `${issuerOrigin}/admin`] : []),
  ];
  const webOrigins = issuerOrigin ? [issuerOrigin] : undefined;

  // Determine the audience based on tenant type
  // Main tenant uses urn:authhero:management for cross-tenant management
  // Child tenants use urn:authhero:tenant:{tenantId} for tenant-specific access
  const audience =
    options.audience ||
    (isControlPlane
      ? "urn:authhero:management"
      : `urn:authhero:tenant:${tenantId}`);

  // Check if tenant already exists
  const existingTenant = await adapters.tenants.get(tenantId);
  if (!existingTenant) {
    if (debug) {
      console.log(`Creating tenant "${tenantId}"...`);
    }
    await adapters.tenants.create({
      id: tenantId,
      friendly_name: tenantName,
      audience,
      sender_email: "noreply@example.com",
      sender_name: "AuthHero",
      // New tenants use the widget login (/u2) for every application.
      flags: { universal_login_version: "2" },
    });

    // Enable allow_organization_name_in_authentication_api for main tenant
    // This includes org_name in tokens, which is needed for multi-tenancy
    // where org_name should match tenant_id
    if (isControlPlane) {
      await adapters.tenants.update(tenantId, {
        allow_organization_name_in_authentication_api: true,
        // Enable permission inheritance so users with global roles (like admin:organizations)
        // can get org tokens without being a member of each organization
        flags: {
          universal_login_version: "2",
          inherit_global_permissions_in_organizations: true,
        },
      });
    }

    if (debug) {
      console.log("✅ Tenant created");
    }
  } else if (debug) {
    console.log(`Tenant "${tenantId}" already exists, skipping...`);
  }

  // Check if signing keys exist
  const { signingKeys } = await adapters.keys.list({ q: "type:jwt_signing" });
  if (signingKeys.length === 0) {
    if (debug) {
      console.log("Creating signing key...");
    }
    const signingKey = await createX509Certificate({
      name: `CN=${tenantId}`,
    });
    await adapters.keys.create(signingKey);
    if (debug) {
      console.log("✅ Signing key created");
    }
  } else if (debug) {
    console.log("Signing key already exists, skipping...");
  }

  // Check if admin user already exists
  const existingUsers = await adapters.users.list(tenantId, {
    q: `username:${escapeLuceneValue(adminUsername)}`,
  });

  let userId: string;

  if (existingUsers.users.length === 0) {
    if (debug) {
      console.log(`Creating admin user "${adminUsername}"...`);
    }

    // Hash password for atomic creation
    const { hash, algorithm } = await hashPassword(adminPassword);

    // Create the admin user with password atomically
    userId = `${USERNAME_PASSWORD_PROVIDER}|${userIdGenerate()}`;
    await adapters.users.create(tenantId, {
      user_id: userId,
      username: adminUsername,
      email: adminEmail,
      email_verified: !!adminEmail,
      connection: Strategy.USERNAME_PASSWORD,
      provider: USERNAME_PASSWORD_PROVIDER,
      password: { hash, algorithm },
    });

    if (debug) {
      console.log("✅ Admin user created");
      console.log(`   Username: ${adminUsername}`);
    }
  } else {
    userId = existingUsers.users[0]!.user_id;
    if (debug) {
      console.log(`Admin user "${adminUsername}" already exists, skipping...`);
    }
  }

  // Create Username-Password-Authentication connection
  const existingConnections = await adapters.connections.list(tenantId);
  const hasPasswordConnection = existingConnections.connections.some(
    (c) => c.name === Strategy.USERNAME_PASSWORD,
  );

  if (!hasPasswordConnection) {
    if (debug) {
      console.log("Creating password connection...");
    }
    // Auth0 stores database connections with strategy "auth0"; only the
    // connection NAME is "Username-Password-Authentication".
    await adapters.connections.create(tenantId, {
      name: Strategy.USERNAME_PASSWORD,
      strategy: DATABASE_CONNECTION_STRATEGY,
      options: {
        attributes: {
          username: {
            identifier: { active: true },
          },
          email: {
            identifier: { active: false },
          },
        },
      },
    });
    if (debug) {
      console.log("✅ Password connection created");
    }
  } else if (debug) {
    console.log("Password connection already exists, skipping...");
  }

  // Create default client
  const existingClient = await adapters.clients.get(tenantId, clientId);
  let clientSecret: string;

  if (!existingClient) {
    if (debug) {
      console.log("Creating default client...");
    }

    // Generate client secret (same pattern as management API route)
    clientSecret = nanoid();
    await adapters.clients.create(tenantId, {
      client_id: clientId,
      client_secret: clientSecret,
      name: "Default Application",
      callbacks,
      allowed_logout_urls: allowedLogoutUrls,
      ...(webOrigins ? { web_origins: webOrigins } : {}),
      connections: [Strategy.USERNAME_PASSWORD],
      client_metadata: {
        universal_login_version: "2",
      },
    });

    if (debug) {
      console.log("✅ Default client created");
      console.log(`   Client ID: ${clientId}`);
      console.log(`   Callback URLs: ${callbacks.join(", ")}`);
      console.log(`   Allowed Logout URLs: ${allowedLogoutUrls.join(", ")}`);
    }
  } else {
    // Use existing client's secret
    clientSecret = existingClient.client_secret || "";
    if (debug) {
      console.log("Default client already exists, skipping...");
    }
  }

  // Create Management API resource server
  // Always use urn:authhero:management as the identifier for the Management API
  // This ensures the admin UI can use the same audience for both single and multi-tenant modes
  const managementApiIdentifier = "urn:authhero:management";
  const hasManagementApi = !!(await findManagementApi(adapters, tenantId));

  if (!hasManagementApi) {
    if (debug) {
      console.log("Creating Management API resource server...");
    }
    await adapters.resourceServers.create(tenantId, {
      name: "Authhero Management API",
      identifier: managementApiIdentifier,
      allow_offline_access: true,
      skip_consent_for_verifiable_first_party_clients: false,
      token_lifetime: 86400,
      token_lifetime_for_web: 7200,
      signing_alg: "RS256",
      scopes: MANAGEMENT_API_SCOPES,
      options: {
        enforce_policies: true,
        token_dialect: "access_token_authz",
      },
    });
    if (debug) {
      console.log("✅ Management API resource server created");
      console.log(`   Identifier: ${managementApiIdentifier}`);
      console.log(`   Scopes: ${MANAGEMENT_API_SCOPES.length} permissions`);
    }
  } else if (debug) {
    console.log("Management API resource server already exists");
  }

  // Designate the interactive default client (reuses the "Default Application"
  // created above) and provision an M2M Management API client. Idempotent, so
  // re-seeding an existing tenant neither duplicates nor clobbers it (#1007).
  await provisionDefaultClients(adapters, tenantId, {
    managementApiIdentifier,
    managementApiScopes: MANAGEMENT_API_SCOPES,
    createManagementClient: options.createManagementClient,
    debug,
  });

  // Create organization with tenant_id as the name (for org-scoped token support)
  // The ID is a generated random string like Auth0's org_xxx pattern
  // Users can authenticate with organization: "control_plane" (the name) when
  // allow_organization_name_in_authentication_api is enabled on the tenant
  const { organizations: existingOrgs } = await adapters.organizations.list(
    tenantId,
    { q: `name:${escapeLuceneValue(tenantId)}` },
  );
  let organization = existingOrgs[0];
  if (!organization) {
    if (debug) {
      console.log(`Creating organization "${tenantId}"...`);
    }
    organization = await adapters.organizations.create(tenantId, {
      id: `org_${nanoid()}`,
      name: tenantId,
      display_name: tenantName,
    });
    if (debug) {
      console.log("✅ Organization created");
    }
  } else if (debug) {
    console.log(`Organization "${tenantId}" already exists, skipping...`);
  }

  // Create admin role granted every management API permission
  const adminRoleName = DEFAULT_ADMIN_ROLE_NAME;
  let adminRole = await findRoleByName(adapters, tenantId, adminRoleName);

  if (!adminRole) {
    if (debug) {
      console.log(`Creating admin role "${adminRoleName}"...`);
    }
    adminRole = await adapters.roles.create(tenantId, {
      name: adminRoleName,
      description: "Full access to tenant management operations",
    });

    // Assign all management API permissions to the admin role
    // Use urn:authhero:management as the identifier to match the resource server
    const adminPermissions = MANAGEMENT_API_SCOPES.map((scope) => ({
      role_id: adminRole!.id,
      resource_server_identifier: managementApiIdentifier,
      permission_name: scope.value,
    }));
    await adapters.rolePermissions.assign(
      tenantId,
      adminRole.id,
      adminPermissions,
    );

    if (debug) {
      console.log(
        `✅ Admin role created with ${MANAGEMENT_API_SCOPES.length} permissions`,
      );
    }
  } else if (debug) {
    console.log(`Admin role "${adminRoleName}" already exists`);
  }

  // An API that already existed may lack scopes added since. After the role,
  // so one created just above already holds every scope.
  if (hasManagementApi) {
    const synced = await syncManagementApi(adapters, { tenantId });
    if (debug) {
      console.log(formatSyncManagementApiResult(synced));
    }
  }

  // Add admin user to the organization
  const existingMembership =
    await adapters.userOrganizations.listUserOrganizations(
      tenantId,
      userId,
      {},
    );
  const isAlreadyMember = existingMembership.organizations.some(
    (org) => org.id === organization.id,
  );

  if (!isAlreadyMember) {
    if (debug) {
      console.log(
        `Adding admin user to organization "${organization.name}"...`,
      );
    }
    await adapters.userOrganizations.create(tenantId, {
      user_id: userId,
      organization_id: organization.id,
    });
    if (debug) {
      console.log("✅ Admin user added to organization");
    }
  } else if (debug) {
    console.log("Admin user already in organization, skipping...");
  }

  // Assign admin role to the user in the organization
  const existingUserRoles = await adapters.userRoles.list(
    tenantId,
    userId,
    undefined,
    organization.id,
  );
  const hasAdminRole = existingUserRoles.some((r) => r.id === adminRole!.id);

  if (!hasAdminRole) {
    if (debug) {
      console.log(
        `Assigning admin role to user in organization "${organization.name}"...`,
      );
    }
    await adapters.userRoles.create(
      tenantId,
      userId,
      adminRole.id,
      organization.id,
    );
    if (debug) {
      console.log("✅ Admin role assigned to user");
    }
  } else if (debug) {
    console.log("Admin user already has admin role, skipping...");
  }

  // Also assign admin role as a global role (without organization)
  // This ensures permissions are included in tokens even when not using organizations
  // Important for single-tenant setups where users may not authenticate with an organization
  const existingGlobalUserRoles = await adapters.userRoles.list(
    tenantId,
    userId,
    undefined,
    "", // Empty string = global role (no organization)
  );
  const hasGlobalAdminRole = existingGlobalUserRoles.some(
    (r) => r.id === adminRole!.id,
  );

  if (!hasGlobalAdminRole) {
    if (debug) {
      console.log("Assigning global admin role to user...");
    }
    await adapters.userRoles.create(
      tenantId,
      userId,
      adminRole.id,
      "", // Empty string = global role
    );
    if (debug) {
      console.log("✅ Global admin role assigned to user");
    }
  } else if (debug) {
    console.log("Admin user already has global admin role, skipping...");
  }

  if (debug) {
    console.log("\n🎉 Seeding complete!");
  }

  return {
    tenantId,
    userId,
    username: adminUsername,
    clientId,
    clientSecret,
  };
}
