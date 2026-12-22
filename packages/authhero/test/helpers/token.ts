import { signJWT } from "../../src/utils/jwt";
import { createX509Certificate } from "../../src/utils/encryption";
import { SigningKey } from "@authhero/adapter-interfaces";
import { MANAGEMENT_API_AUDIENCE } from "../../src/middlewares/authentication";

let signingKey: SigningKey | null = null;

export function pemToBuffer(pem: string): ArrayBuffer {
  const base64String = pem
    .replace(/^-----BEGIN RSA PRIVATE KEY-----/, "")
    .replace(/-----END RSA PRIVATE KEY-----/, "")
    .replace(/^-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/^-----BEGIN PUBLIC KEY-----/, "")
    .replace(/-----END PUBLIC KEY-----/, "")
    .replace(/\s/g, "");

  return Uint8Array.from(atob(base64String), (c) => c.charCodeAt(0)).buffer;
}

export async function getCertificate() {
  if (!signingKey) {
    signingKey = await createX509Certificate({
      name: "CN=authhero",
    });
  }

  return signingKey;
}

export interface CreateTokenParams {
  user_id?: string;
  tenant_id?: string;
  scope?: string;
  permissions?: string[];
  aud?: string;
  // Issuer; defaults to the test ISSUER. A custom-domain request expects
  // `https://<custom domain>/`.
  iss?: string;
  // Authorized party — the client the token was issued to. Auth0 sets this
  // on client-credentials tokens; the management middleware copies it into
  // ctx.var.client_id.
  azp?: string;
  // OIDC Core 5.5 — list of claim names the original /authorize request
  // asked for under `claims.userinfo`. Tests use this to exercise the
  // `requested_userinfo_claims` access-token slot end-to-end.
  requested_userinfo_claims?: string[];
  // Organization the token was issued for (org-scoped tokens).
  org_id?: string;
  // The organization's name, as `allow_organization_name_in_authentication_api`
  // puts it in the token.
  org_name?: string;
  // JWT ID — surfaced in sapi logs as details.request.auth.credentials.jti.
  jti?: string;
  // RFC 8693 actor: who acts as `user_id`.
  act?: { sub: string; client_id?: string };
}

export async function createToken(params?: CreateTokenParams) {
  const certificate = await getCertificate();

  return signJWT(
    "RS256",
    pemToBuffer(certificate.pkcs7!),
    {
      aud: params?.aud ?? MANAGEMENT_API_AUDIENCE,
      scope: params?.scope ?? "openid email profile",
      permissions: params?.permissions || [],
      sub: params?.user_id || "userId",
      iss: params?.iss ?? "http://localhost:3000/",
      tenant_id: params?.tenant_id,
      ...(params?.azp ? { azp: params.azp } : {}),
      ...(params?.org_id ? { org_id: params.org_id } : {}),
      ...(params?.org_name ? { org_name: params.org_name } : {}),
      ...(params?.jti ? { jti: params.jti } : {}),
      ...(params?.act ? { act: params.act } : {}),
      ...(params?.requested_userinfo_claims
        ? { requested_userinfo_claims: params.requested_userinfo_claims }
        : {}),
    },
    {
      includeIssuedTimestamp: true,
      expiresInSeconds: 3600,
      headers: {
        kid: certificate.kid,
      },
    },
  );
}

const ADMIN_PERMISSIONS = [
  "create:actions",
  "create:client_grants",
  "create:client_registration_tokens",
  "create:clients",
  "create:connections",
  "create:custom_domains",
  "create:email_provider",
  "create:email_templates",
  "create:flows",
  "create:forms",
  "create:group_members",
  "create:group_roles",
  "create:groups",
  "create:guardian_enrollment_tickets",
  "create:hooks",
  "create:log_streams",
  "create:migration_sources",
  "create:organization_connections",
  "create:organization_group_roles",
  "create:organization_member_roles",
  "create:organizations",
  "create:proxy_routes",
  "create:resource_servers",
  "create:roles",
  "create:directory_provisionings",
  "create:scim_config",
  "create:scim_token",
  "create:signing_keys",
  "create:user_tickets",
  "create:token_exchange_profiles",
  "create:self_service_profiles",
  "create:sso_access_tickets",
  "create:users",
  "delete:actions",
  "delete:branding",
  "delete:client_grants",
  "delete:client_registration_tokens",
  "delete:clients",
  "delete:connections",
  "delete:custom_domains",
  "delete:email_provider",
  "delete:flows",
  "delete:forms",
  "delete:grants",
  "delete:group_members",
  "delete:group_roles",
  "delete:groups",
  "delete:hooks",
  "delete:log_streams",
  "delete:migration_sources",
  "delete:organization_connections",
  "delete:organization_group_roles",
  "delete:organization_member_roles",
  "delete:organizations",
  "delete:prompts",
  "delete:proxy_routes",
  "delete:refresh_tokens",
  "delete:resource_servers",
  "delete:roles",
  "delete:directory_provisionings",
  "delete:scim_config",
  "delete:scim_token",
  "delete:sessions",
  "delete:token_exchange_profiles",
  "delete:self_service_profiles",
  "delete:sso_access_tickets",
  "delete:users",
  "read:actions",
  "read:attack_protection",
  "read:branding",
  "read:client_grants",
  "read:client_registration_tokens",
  "read:clients",
  "read:connections",
  "read:custom_domains",
  "read:email_provider",
  "read:email_templates",
  "read:flows",
  "read:forms",
  "read:grants",
  "read:group_members",
  "read:group_roles",
  "read:groups",
  "read:guardian_factors",
  "read:hooks",
  "read:log_streams",
  "read:logs",
  "read:migration_sources",
  "read:organization_connections",
  "read:organization_group_roles",
  "read:organization_groups",
  "read:organization_member_roles",
  "read:organizations",
  "read:prompts",
  "read:proxy_routes",
  "read:refresh_tokens",
  "read:resource_servers",
  "read:roles",
  "read:directory_provisionings",
  "read:scim_config",
  "read:scim_token",
  "read:sessions",
  "read:signing_keys",
  "read:stats",
  "read:tenant_operations",
  "create:tenant_operations",
  "read:tenant_data",
  "create:tenant_data",
  "read:tenants",
  "read:token_exchange_profiles",
  "read:self_service_profiles",
  "read:self_service_profile_custom_texts",
  "read:users",
  "update:actions",
  "update:attack_protection",
  "update:branding",
  "update:client_grants",
  "update:clients",
  "update:connections",
  "update:custom_domains",
  "update:email_provider",
  "update:email_templates",
  "update:flows",
  "update:forms",
  "update:groups",
  "update:guardian_factors",
  "update:hooks",
  "update:log_streams",
  "update:logs",
  "update:migration_sources",
  "update:organization_connections",
  "update:organizations",
  "update:prompts",
  "update:proxy_routes",
  "update:resource_servers",
  "update:roles",
  "update:directory_provisionings",
  "update:scim_config",
  "update:sessions",
  "update:signing_keys",
  "update:tenants",
  "update:token_exchange_profiles",
  "update:self_service_profiles",
  "update:self_service_profile_custom_texts",
  "update:users",
];

export async function getAdminToken(overrides?: Partial<CreateTokenParams>) {
  return createToken({
    permissions: ADMIN_PERMISSIONS,
    aud: MANAGEMENT_API_AUDIENCE,
    ...overrides,
  });
}
