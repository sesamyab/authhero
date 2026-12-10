import type { GetListParams, SortPayload } from "ra-core";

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
  /**
   * The tenant group this group is nested in (AuthHero extension, #1883
   * phase 2). Absent for a top-level group.
   */
  parent_id?: string | null;
}

export const GROUP_TYPE_LABELS: Record<GroupType, string> = {
  connection: "Connection (SCIM)",
  organization: "Organization",
  tenant: "Tenant",
};

/**
 * getList params for every row of a group sub-list. The data provider follows
 * all of the server's cursors; `meta.allRows` makes it return every row it
 * read instead of one page, however large the list is.
 */
export function allRows(sort: SortPayload): GetListParams {
  return {
    pagination: { page: 1, perPage: 100 },
    sort,
    filter: {},
    meta: { allRows: true },
  };
}
