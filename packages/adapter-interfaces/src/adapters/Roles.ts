import { Role, RoleInsert } from "../types";
import { ListParams } from "../types/ListParams";
import { Totals } from "../types";
import { CreateOptions } from "../types/ImportMetadata";

export interface ListRolesResponse extends Totals {
  roles: Role[];
}

export interface RolesAdapter {
  /**
   * Creates a role. When `role.id` is set, the role must be stored and returned
   * with that id, and an id that is already taken must be refused instead of
   * replacing the role. Callers rely on it: they write rows that refer to the
   * role, such as its permissions, before the role itself.
   */
  create(
    tenantId: string,
    role: RoleInsert,
    options?: CreateOptions,
  ): Promise<Role>;
  get(tenantId: string, roleId: string): Promise<Role | null>;
  list(tenantId: string, params?: ListParams): Promise<ListRolesResponse>;
  update(
    tenantId: string,
    roleId: string,
    updates: Partial<Role>,
  ): Promise<boolean>;
  remove(tenantId: string, roleId: string): Promise<boolean>;
}
