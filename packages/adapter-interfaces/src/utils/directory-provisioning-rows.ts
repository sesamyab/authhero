import {
  DirectoryMappingEntry,
  DirectoryProvisioning,
  SynchronizedGroup,
  directoryMappingEntrySchema,
  directorySyncStatusSchema,
  synchronizeGroupsSchema,
} from "../types/DirectoryProvisioning";
import { DirectorySyncState } from "../adapters/DirectoryProvisionings";

/** The columns of `directory_provisionings` the SQL adapters read. */
export interface DirectoryProvisioningRow {
  connection_id: string;
  strategy: string;
  mapping: string;
  synchronize_automatically: number | boolean;
  synchronize_groups: string;
  created_at: string;
  updated_at: string;
  last_synchronization_at: string | null;
  last_synchronization_status: string | null;
  last_synchronization_error: string | null;
  next_synchronization_at: string | null;
  synchronization_id: string | null;
}

function parseJson(raw: string | null): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function parseMapping(raw: string): DirectoryMappingEntry[] {
  const parsed = directoryMappingEntrySchema.array().safeParse(parseJson(raw));
  return parsed.success ? parsed.data : [];
}

export function directoryProvisioningFromRow(
  row: DirectoryProvisioningRow,
): DirectoryProvisioning {
  const groups = synchronizeGroupsSchema.safeParse(row.synchronize_groups);
  const status = directorySyncStatusSchema.safeParse(
    row.last_synchronization_status,
  );
  return {
    connection_id: row.connection_id,
    strategy: row.strategy,
    mapping: parseMapping(row.mapping),
    synchronize_automatically: !!row.synchronize_automatically,
    synchronize_groups: groups.success ? groups.data : "off",
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(row.last_synchronization_at
      ? { last_synchronization_at: row.last_synchronization_at }
      : {}),
    ...(status.success ? { last_synchronization_status: status.data } : {}),
    ...(row.last_synchronization_error
      ? { last_synchronization_error: row.last_synchronization_error }
      : {}),
    ...(row.next_synchronization_at
      ? { next_synchronization_at: row.next_synchronization_at }
      : {}),
    ...(row.synchronization_id
      ? { synchronization_id: row.synchronization_id }
      : {}),
  };
}

export function directorySyncStateFromRow(
  raw: string | null,
): DirectorySyncState | undefined {
  const parsed = parseJson(raw);
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? Object.fromEntries(Object.entries(parsed))
    : undefined;
}

export function synchronizedGroupFromRow(row: {
  group_id: string;
  name: string | null;
  email: string | null;
  direct_members_count: number | null;
}): SynchronizedGroup {
  return {
    id: row.group_id,
    ...(row.name !== null ? { name: row.name } : {}),
    ...(row.email !== null ? { email: row.email } : {}),
    ...(row.direct_members_count !== null
      ? { direct_members_count: row.direct_members_count }
      : {}),
  };
}
