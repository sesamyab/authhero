import { z } from "@hono/zod-openapi";
import { GROUP_NAME_MAX_LENGTH, groupNameError } from "../utils/group-name";

/**
 * User groups (#1883), following Auth0's Enterprise Groups. Members of a group
 * inherit the roles assigned to it. Groups belong to the tenant; the
 * organization scope sits on the role assignment (`GroupRole`), as it does for
 * `UserRole`.
 *
 * - `connection`: provisioned through SCIM `/Groups` on an enterprise
 *   connection; `connection_id` is set and SCIM owns the members.
 * - `tenant`: created through `POST /api/v2/groups` (an AuthHero extension);
 *   members are managed through the Management API.
 * - `organization`: reserved by Auth0's schema, not used.
 */
export const groupTypeSchema = z
  .enum(["connection", "organization", "tenant"])
  .openapi({ description: "How the group is managed" });
export type GroupType = z.infer<typeof groupTypeSchema>;

/**
 * Default limit on nesting (#1883 phase 2): a group may have at most this many
 * ancestors, so a tree has at most `DEFAULT_GROUP_MAX_DEPTH + 1` levels.
 */
export const DEFAULT_GROUP_MAX_DEPTH = 5;

/** Auth0 group ids are `grp_` followed by 14–22 base58 characters. */
export const GROUP_ID_PREFIX = "grp_";
export const GROUP_ID_PATTERN = /^grp_[1-9a-km-zA-HJ-NP-Z]{14,22}$/;

// 1–128 printable Unicode characters; see `groupNameError`. Auth0 allows only
// printable ASCII. Length is checked in code points, so it is not expressed
// as `.max()` (UTF-16 units); the OpenAPI `maxLength` counts code points too.
const groupNameSchema = z
  .string()
  .superRefine((name, ctx) => {
    const error = groupNameError(name);
    if (error) {
      ctx.addIssue({
        code: "custom",
        message: error.charAt(0).toUpperCase() + error.slice(1),
      });
    }
  })
  .openapi({
    minLength: 1,
    maxLength: GROUP_NAME_MAX_LENGTH,
    description:
      "Name of the group, returned exactly as sent. Unique per connection (or among tenant groups), compared exactly. 1–128 printable Unicode characters: no control characters, line breaks, bidi controls, invisible formatting characters or unpaired surrogates. Auth0 allows only printable ASCII.",
  });

export const groupInsertSchema = z.object({
  id: z.string().regex(GROUP_ID_PATTERN).optional().openapi({
    description:
      "Unique identifier of the group (`grp_…`). Generated when omitted.",
  }),
  type: groupTypeSchema.optional().openapi({
    description: "Defaults to `tenant`.",
  }),
  name: groupNameSchema,
  connection_id: z.string().max(191).optional().openapi({
    description: "Connection that provisions the group (connection groups).",
  }),
  external_id: z.string().max(256).optional().openapi({
    description: "Identifier of the group in the external IdP (SCIM).",
  }),
  description: z.string().max(255).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type GroupInsert = z.infer<typeof groupInsertSchema>;

export const groupSchema = groupInsertSchema.extend({
  id: z.string().openapi({ description: "Unique identifier of the group" }),
  name: z.string().openapi({
    description:
      "Name of the group. Unique per connection (or among tenant groups). A group from a directory sync can have up to 150 characters.",
  }),
  type: groupTypeSchema,
  parent_id: z.string().optional().openapi({
    description:
      "AuthHero extension: the group this group is nested in. Absent for a top-level group. Members of a nested group inherit the roles of every ancestor group.",
  }),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Group = z.infer<typeof groupSchema>;

export const groupListSchema = z.array(groupSchema);
export type GroupList = z.infer<typeof groupListSchema>;

/** Fields a group update may change. */
export const groupUpdateSchema = groupInsertSchema
  .pick({ name: true, description: true, metadata: true, external_id: true })
  .partial();
export type GroupUpdate = z.infer<typeof groupUpdateSchema>;

// Group membership (user -> group)
export const userGroupInsertSchema = z.object({
  user_id: z.string(),
  group_id: z.string(),
});
export type UserGroupInsert = z.infer<typeof userGroupInsertSchema>;

export const userGroupSchema = userGroupInsertSchema.extend({
  tenant_id: z.string(),
  created_at: z.string(),
});
export type UserGroup = z.infer<typeof userGroupSchema>;

export const userGroupListSchema = z.array(userGroupSchema);
export type UserGroupList = z.infer<typeof userGroupListSchema>;

// Role assigned to a group. organization_id "" (or omitted) is tenant-level;
// "<org>" applies only in that organization's tokens.
export const groupRoleInsertSchema = z.object({
  group_id: z.string(),
  role_id: z.string(),
  organization_id: z.string().optional(),
});
export type GroupRoleInsert = z.infer<typeof groupRoleInsertSchema>;

export const groupRoleSchema = groupRoleInsertSchema.extend({
  tenant_id: z.string(),
  created_at: z.string(),
});
export type GroupRole = z.infer<typeof groupRoleSchema>;

export const groupRoleListSchema = z.array(groupRoleSchema);
export type GroupRoleList = z.infer<typeof groupRoleListSchema>;
