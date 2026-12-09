export type GroupType = "connection" | "organization" | "tenant";

export interface GroupRecord {
  id: string;
  name: string;
  type: GroupType;
  connection_id?: string;
  external_id?: string;
  description?: string;
  created_at?: string;
  updated_at?: string;
  /** Set by `GET /users/{id}/groups`. */
  membership_created_at?: string;
}

export const GROUP_TYPE_LABELS: Record<GroupType, string> = {
  connection: "Connection (SCIM)",
  organization: "Organization",
  tenant: "Tenant",
};

/**
 * Fetch every row of a nested list. The data provider reads the group
 * sub-lists in full and pages them client-side, so one large page is enough.
 */
export const ALL_ROWS = { page: 1, perPage: 10000 };
