import { z } from "@hono/zod-openapi";

/**
 * Directory provisioning (directory sync): users, groups and memberships that
 * AuthHero fetches from a connection's identity provider. Follows Auth0's
 * `directory-provisioning` API. Nothing here is specific to one identity
 * provider.
 */
export const directoryMappingEntrySchema = z.strictObject({
  auth0: z
    .string()
    .min(1)
    .openapi({ description: "The field location in the AuthHero user" }),
  idp: z
    .string()
    .min(1)
    .openapi({ description: "The field location in the directory's user" }),
});
export type DirectoryMappingEntry = z.infer<typeof directoryMappingEntrySchema>;

/**
 * `all`: every group of the directory; `selected`: only the groups listed
 * with `synchronized-groups`; `off`: users only.
 */
export const synchronizeGroupsSchema = z.enum(["all", "off", "selected"]);
export type SynchronizeGroups = z.infer<typeof synchronizeGroupsSchema>;

export const directorySyncStatusSchema = z.enum(["completed", "failed"]);
export type DirectorySyncStatus = z.infer<typeof directorySyncStatusSchema>;

export const directoryProvisioningInsertSchema = z.object({
  connection_id: z.string(),
  strategy: z.string(),
  mapping: z.array(directoryMappingEntrySchema),
  synchronize_automatically: z.boolean(),
  synchronize_groups: synchronizeGroupsSchema,
  /** When the next automatic sync is due. */
  next_synchronization_at: z.string().optional(),
});
export type DirectoryProvisioningInsert = z.infer<
  typeof directoryProvisioningInsertSchema
>;

export const directoryProvisioningSchema =
  directoryProvisioningInsertSchema.extend({
    created_at: z.string(),
    updated_at: z.string(),
    last_synchronization_at: z.string().optional(),
    last_synchronization_status: directorySyncStatusSchema.optional(),
    last_synchronization_error: z.string().optional(),
    /** The sync that is waiting or running, if any. */
    synchronization_id: z.string().optional(),
  });
export type DirectoryProvisioning = z.infer<typeof directoryProvisioningSchema>;

export type DirectoryProvisioningUpdate = Partial<
  Omit<DirectoryProvisioningInsert, "connection_id" | "strategy">
>;

/** A group picked for `synchronize_groups: "selected"`. */
export const synchronizedGroupSchema = z.object({
  id: z.string().openapi({ description: "The group's id in the directory" }),
  name: z.string().optional(),
  email: z.string().optional(),
  direct_members_count: z.number().int().optional(),
});
export type SynchronizedGroup = z.infer<typeof synchronizedGroupSchema>;
