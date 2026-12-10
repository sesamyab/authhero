import { z } from "@hono/zod-openapi";
import { credentialString } from "../utils/credentials";
import { configInheritanceShape } from "./ConfigInheritance";

export const resourceServerScopeSchema = z.object({
  value: z.string(),
  description: z.string().optional(),
});
export type ResourceServerScope = z.infer<typeof resourceServerScopeSchema>;

export const resourceServerOptionsSchema = z.object({
  token_dialect: z.enum(["access_token", "access_token_authz"]).optional(),
  enforce_policies: z.boolean().optional(),
  allow_skipping_userinfo: z.boolean().optional(),
  skip_userinfo: z.boolean().optional(),
  persist_client_authorization: z.boolean().optional(),
  enable_introspection_endpoint: z.boolean().optional(),
  mtls: z
    .object({
      bound_access_tokens: z.boolean().optional(),
    })
    .optional(),
  // AuthHero extensions (#1883), not part of Auth0.
  include_groups_claim: z.boolean().nullable().optional().openapi({
    description:
      "AuthHero extension. Add a `groups` claim (RFC 9068 §2.2.3.1) to user access tokens for this API: the names of the user's groups and of every group they are nested in. Unset or `null` falls back to the tenant's `flags.include_groups_claim`; off by default. Send `null` to clear a value (options are merged on update).",
  }),
  max_permissions_in_token: z
    .number()
    .int()
    .min(0)
    .nullable()
    .optional()
    .openapi({
      description:
        "AuthHero extension. With `token_dialect: access_token_authz`, the most permissions an access token for this API carries. Above it the token has no `permissions` claim and carries a `roles` claim (RFC 9068 §2.2.3.1) with the names of the user's roles that grant permissions on this API instead; the API reads the full list from `GET /api/v2/users/{id}/effective-permissions`. Unset or `null` means no cap; send `null` to remove one (options are merged on update). Ignored for the Management API.",
    }),
});
export type ResourceServerOptions = z.infer<typeof resourceServerOptionsSchema>;

export const resourceServerInsertSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  identifier: z.string(),
  scopes: z.array(resourceServerScopeSchema).optional(),
  signing_alg: z.string().optional(),
  signing_secret: credentialString().optional(),
  token_lifetime: z.number().default(86400),
  token_lifetime_for_web: z.number().default(7200),
  skip_consent_for_verifiable_first_party_clients: z.boolean().optional(),
  allow_offline_access: z.boolean().optional(),
  verificationKey: z.string().optional(),
  options: resourceServerOptionsSchema.optional(),
  is_system: z.boolean().optional(),
  ...configInheritanceShape,
  metadata: z.record(z.string(), z.any()).optional(),
});
export type ResourceServerInsert = z.input<typeof resourceServerInsertSchema>;

export const resourceServerSchema = resourceServerInsertSchema.extend({
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});
export type ResourceServer = z.infer<typeof resourceServerSchema>;

export const resourceServerListSchema = z.array(resourceServerSchema);
export type ResourceServerList = z.infer<typeof resourceServerListSchema>;
