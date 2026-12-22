import { z } from "@hono/zod-openapi";
import { baseEntitySchema } from "./BaseEntity";
import { configInheritanceShape } from "./ConfigInheritance";

// Define allowed trigger IDs for different hook types
const webHookAllowedTriggers = z.enum([
  "pre-user-registration",
  "post-user-registration",
  "post-user-login",
  "post-user-update",
  "validate-registration-username",
  "pre-user-deletion",
  "post-user-deletion",
  // Potentially other triggers specific to webhooks in the future
]);

/**
 * Form hooks interrupt the flow by redirecting the browser to a rendered form
 * and resuming the transaction afterwards, so they need an interactive request
 * to hijack and a login session to resume into. Only `post-user-login` has
 * both, and it is the only trigger that dispatches `handleFormHook`.
 *
 * The registration, update and deletion triggers run as decorators on
 * `users.create` / `users.update` / `users.remove` — they also fire for the
 * management API, SCIM and tenant imports, and they return a `User`, not a
 * `Response`, so there is no channel to hand a redirect back through.
 * `validate-registration-username` is a synchronous predicate with nowhere to
 * redirect to. Form hooks on any of those were accepted and stored but could
 * never run, which is indistinguishable from a broken form.
 */
const formHookAllowedTriggers = z.enum(["post-user-login"]);

const templateHookAllowedTriggers = z.enum([
  "post-user-login",
  "post-user-registration",
  "post-user-update",
  "credentials-exchange",
]);

const codeHookAllowedTriggers = z.enum([
  "validate-registration-username",
  "post-user-login",
  "credentials-exchange",
  "pre-user-registration",
  "post-user-registration",
  "pre-user-update",
  "post-user-update",
  "pre-user-deletion",
  "post-user-deletion",
  // AuthHero extension (Auth0 has no pre-login trigger): runs before a
  // universal-login screen is shown and when it is submitted, and may redirect
  // the user elsewhere or deny. `metadata.screens` limits which screens a
  // binding runs for; see `PreScreen.ts`.
  "pre-screen",
  // Auth0's custom provider triggers: the bound action delivers outgoing
  // emails / text messages itself instead of the tenant's provider. AuthHero
  // extension: the hook's `metadata.message_types` limits which message types
  // the action handles (empty or missing = all, as in Auth0).
  "custom-email-provider",
  "custom-phone-provider",
]);

// Page hooks render a built-in universal-login interstitial (e.g. the
// impersonation page) after authentication, so they only make sense on the
// post-login trigger.
const pageHookAllowedTriggers = z.enum(["post-user-login"]);

/**
 * The field that identifies each hook variant, paired with the triggers that
 * variant can run on. The runtime type guards (`isFormHook` and friends)
 * duck-type on exactly these fields, so this table is the single description
 * of "which hook is this, and where can it run".
 */
const hookVariantTriggers: ReadonlyArray<{
  field: string;
  triggers: readonly string[];
}> = [
  { field: "url", triggers: webHookAllowedTriggers.options },
  { field: "form_id", triggers: formHookAllowedTriggers.options },
  { field: "template_id", triggers: templateHookAllowedTriggers.options },
  { field: "code_id", triggers: codeHookAllowedTriggers.options },
  { field: "page_id", triggers: pageHookAllowedTriggers.options },
];

/**
 * Triggers the given stored hook is allowed to run on, or `undefined` when the
 * value isn't a recognisable hook.
 *
 * Needed because the update path validates a union of *partial* variant
 * schemas: a body carrying only `trigger_id` matches whichever member has no
 * other required field left, so the stored hook's type is invisible to the
 * request validator. Callers re-check the incoming trigger against the row
 * they're about to modify.
 */
export function allowedTriggersForHook(
  hook: unknown,
): readonly string[] | undefined {
  if (!hook || typeof hook !== "object") {
    return undefined;
  }
  for (const variant of hookVariantTriggers) {
    if (typeof Reflect.get(hook, variant.field) === "string") {
      return variant.triggers;
    }
  }
  return undefined;
}

/**
 * Built-in universal-login pages a page hook can interrupt the login with.
 * The runtime redirects to `/u/{page_id}` (or `/u2/{page_id}`), so this enum
 * is the allowlist of interstitial screens — a free-form string would let a
 * misconfigured hook bounce logins to an arbitrary universal-login path.
 */
export const hookPageId = z.enum(["impersonate"]);
export type HookPageId = z.infer<typeof hookPageId>;

// Available template IDs mapped to their trigger types
export const hookTemplateId = z.enum([
  "ensure-username",
  "set-preferred-username",
  "account-linking",
]);
export type HookTemplateId = z.infer<typeof hookTemplateId>;

/**
 * Registry of available hook templates.
 * Maps template IDs to their metadata and allowed triggers. Some templates
 * (e.g. `account-linking`) can bind to more than one trigger; in that case
 * `trigger_ids` lists every trigger the template supports.
 */
export const hookTemplates: Record<
  HookTemplateId,
  {
    name: string;
    description: string;
    trigger_ids: string[];
  }
> = {
  "ensure-username": {
    name: "Ensure Username",
    description:
      "Automatically assigns a username to users who sign in without one. Creates a linked username account for social/email users.",
    trigger_ids: ["post-user-login"],
  },
  "set-preferred-username": {
    name: "Set Preferred Username",
    description:
      "Sets the preferred_username claim on tokens based on the username from the primary or linked user.",
    trigger_ids: ["credentials-exchange"],
  },
  "account-linking": {
    name: "Account Linking",
    description:
      "Links a user to an existing primary account with the same verified email. Idempotent — safe to run on every login, registration, and email update.",
    trigger_ids: [
      "post-user-login",
      "post-user-registration",
      "post-user-update",
    ],
  },
};

// Base properties common to hook definitions (excluding hook_id and trigger_id which vary)
const hookBaseCommonProperties = {
  enabled: z.boolean().default(false),
  synchronous: z.boolean().default(false),
  priority: z.number().optional(),
  hook_id: z.string().optional(),
  /**
   * Free-form key/value bag for hook properties. Two well-known keys:
   *
   * - `inheritable: true` — shares a control-plane hook with its sub-tenants.
   *   Only read when `scope` is not set. Use `scope` instead: it always wins.
   * - Template-specific options. Templates read their config here, e.g.
   *   `account-linking` reads `copy_user_metadata: true` to merge secondary
   *   user_metadata into the primary on link.
   *
   * Everything else is opaque to the runtime. Persisted as JSON.
   */
  metadata: z.record(z.string(), z.unknown()).optional(),
  ...configInheritanceShape,
};

const webHookInsertSchema = z.object({
  ...hookBaseCommonProperties,
  trigger_id: webHookAllowedTriggers,
  url: z.string(),
});

const formHookInsertSchema = z.object({
  ...hookBaseCommonProperties,
  trigger_id: formHookAllowedTriggers,
  form_id: z.string(),
});

const templateHookInsertSchema = z.object({
  ...hookBaseCommonProperties,
  trigger_id: templateHookAllowedTriggers,
  template_id: hookTemplateId,
});

const codeHookInsertSchema = z.object({
  ...hookBaseCommonProperties,
  trigger_id: codeHookAllowedTriggers,
  code_id: z.string(),
});

const pageHookInsertSchema = z.object({
  ...hookBaseCommonProperties,
  trigger_id: pageHookAllowedTriggers,
  page_id: hookPageId,
  /**
   * Permission name the logged-in user must hold on the tenant for the page
   * to interrupt the login (e.g. `users:impersonate`). Omitted means the page
   * shows for every fresh login.
   */
  permission_required: z.string().optional(),
});

export const hookInsertSchema = z.union([
  webHookInsertSchema,
  formHookInsertSchema,
  templateHookInsertSchema,
  codeHookInsertSchema,
  pageHookInsertSchema,
]);
export type HookInsert = z.infer<typeof hookInsertSchema>;

const webHookSchema = z
  .object({
    ...hookBaseCommonProperties,
    trigger_id: webHookAllowedTriggers,
  })
  .extend(baseEntitySchema.shape)
  .extend({
    hook_id: z.string(),
    url: z.string(),
  });

const formHookSchema = z
  .object({
    ...hookBaseCommonProperties,
    trigger_id: formHookAllowedTriggers,
  })
  .extend(baseEntitySchema.shape)
  .extend({
    hook_id: z.string(),
    form_id: z.string(),
  });

const templateHookSchema = z
  .object({
    ...hookBaseCommonProperties,
    trigger_id: templateHookAllowedTriggers,
  })
  .extend(baseEntitySchema.shape)
  .extend({
    hook_id: z.string(),
    template_id: hookTemplateId,
  });

const codeHookSchema = z
  .object({
    ...hookBaseCommonProperties,
    trigger_id: codeHookAllowedTriggers,
  })
  .extend(baseEntitySchema.shape)
  .extend({
    hook_id: z.string(),
    code_id: z.string(),
  });

const pageHookSchema = z
  .object({
    ...hookBaseCommonProperties,
    trigger_id: pageHookAllowedTriggers,
  })
  .extend(baseEntitySchema.shape)
  .extend({
    hook_id: z.string(),
    page_id: hookPageId,
    permission_required: z.string().optional(),
  });

export const hookSchema = z.union([
  webHookSchema,
  formHookSchema,
  templateHookSchema,
  codeHookSchema,
  pageHookSchema,
]);

export type Hook = z.infer<typeof hookSchema>;
