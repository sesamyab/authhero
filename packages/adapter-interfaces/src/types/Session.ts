import { z } from "@hono/zod-openapi";
import { deviceSchema } from "./Device";
import { sessionTransferProvenanceSchema } from "./SessionTransfer";

export const sessionAuthenticationMethodSchema = z.object({
  name: z
    .string()
    .describe(
      'Authentication method name, e.g. "mfa" for a completed second factor or "federated" for a Google Workspace sign-in',
    ),
  timestamp: z.string().describe("When the method was completed (ISO 8601)"),
  type: z
    .string()
    .optional()
    .describe(
      'For "mfa": the authentication method type used, e.g. "totp", "phone", "passkey"',
    ),
  connection: z
    .string()
    .optional()
    .describe('For "federated": the connection the user signed in through'),
  hosted_domain: z
    .string()
    .optional()
    .describe(
      'For "federated": the hosted domain (`hd`) of the validated Google ID token',
    ),
});

export type SessionAuthenticationMethod = z.infer<
  typeof sessionAuthenticationMethodSchema
>;

export const sessionImpersonationSchema = z.object({
  client_id: z.string().describe("The client that got the other user's tokens"),
  user_id: z.string().describe("The user the session's user acted as"),
  started_at: z.string().describe("When the impersonation started (ISO 8601)"),
});

export type SessionImpersonation = z.infer<typeof sessionImpersonationSchema>;

export const sessionAuthenticationSchema = z.object({
  methods: z.array(sessionAuthenticationMethodSchema),
  impersonations: z
    .array(sessionImpersonationSchema)
    .optional()
    .describe(
      "Clients where the session's user currently acts as another user. The session itself always belongs to `user_id`",
    ),
});

export type SessionAuthentication = z.infer<typeof sessionAuthenticationSchema>;

export const sessionInsertSchema = z.object({
  id: z.string(),
  revoked_at: z.string().optional(),
  used_at: z.string().optional(),
  user_id: z.string().describe("The user ID associated with the session"),
  expires_at: z.string().optional(),
  login_session_id: z.string(),
  idle_expires_at: z.string().optional(),
  device: deviceSchema.describe(
    "Metadata related to the device used in the session",
  ),
  clients: z
    .array(z.string())
    .describe("List of client details for the session"),
  authentication: sessionAuthenticationSchema
    .optional()
    .describe(
      "Authentication methods completed in this session (MFA and Google Workspace sign-ins)",
    ),
  session_transfer: sessionTransferProvenanceSchema
    .optional()
    .describe(
      "Set when the session was created by redeeming a session_transfer_token",
    ),
});

export type SessionInsert = z.infer<typeof sessionInsertSchema>;

export const sessionSchema = z
  .object({
    created_at: z.string(),
    updated_at: z.string(),
    authenticated_at: z.string(),
    last_interaction_at: z.string(),
  })
  .extend(sessionInsertSchema.shape);

export type Session = z.infer<typeof sessionSchema>;
