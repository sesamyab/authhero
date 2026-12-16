import { useEffect, useState, type ReactNode } from "react";
import type { GetListParams, RaRecord } from "ra-core";
import { useCreatePath, useDataProvider } from "ra-core";
import { Link, useParams } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { FramedTable } from "@/components/FramedTable";
import { LoadingState } from "@/components/states/LoadingState";

/**
 * Effective access (#1883 phase 2, an AuthHero extension): every role and
 * permission granted to this user, and where each comes from. Reads
 * GET /users/{id}/effective-roles and /effective-permissions, which resolve
 * grants by the same rule as token issuance: direct assignments plus roles
 * inherited through the user's groups and the groups those sit in. These are
 * grants, not a token's claims: the token size cap, Actions and organization
 * membership decide what a token carries.
 */

export type PermissionSource =
  | { type: "direct" }
  | { type: "role"; role_id: string; group_id?: string; depth?: number };

export type RoleSource =
  | { type: "direct" }
  | { type: "group"; group_id: string; depth?: number };

export interface EffectiveRole extends RaRecord {
  id: string;
  name: string;
  sources: RoleSource[];
}

export interface EffectivePermission extends RaRecord {
  resource_server_identifier: string;
  permission_name: string;
  sources: PermissionSource[];
}

interface ResourceServer extends RaRecord {
  identifier: string;
  name?: string;
}

interface Organization extends RaRecord {
  name?: string;
  display_name?: string;
}

interface NamedRecord extends RaRecord {
  name?: string;
}

// shadcn's SelectItem cannot use an empty string as its value.
const ALL = "__all__";

const LIST_PARAMS: GetListParams = {
  pagination: { page: 1, perPage: 100 },
  sort: { field: "name", order: "ASC" },
  filter: {},
};

function groupIdsOf(
  roles: EffectiveRole[],
  permissions: EffectivePermission[],
): string[] {
  const ids = new Set<string>();
  for (const role of roles) {
    for (const source of role.sources) {
      if (source.type === "group") ids.add(source.group_id);
    }
  }
  for (const permission of permissions) {
    for (const source of permission.sources) {
      if (source.type === "role" && source.group_id) ids.add(source.group_id);
    }
  }
  return [...ids];
}

/** "member" for the user's own group, otherwise how far up it sits. */
export function depthLabel(depth: number | undefined): string {
  if (!depth) return "member";
  return depth === 1 ? "1 level up" : `${depth} levels up`;
}

function SourceBadge({ children }: { children: ReactNode }) {
  return (
    <Badge variant="outline" className="font-normal">
      {children}
    </Badge>
  );
}

export function EffectiveAccessTab() {
  const { id: userId } = useParams();
  const dataProvider = useDataProvider();
  const createPath = useCreatePath();
  const [resourceServers, setResourceServers] = useState<ResourceServer[]>([]);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [audience, setAudience] = useState(ALL);
  const [organizationId, setOrganizationId] = useState(ALL);
  const [roles, setRoles] = useState<EffectiveRole[]>([]);
  const [permissions, setPermissions] = useState<EffectivePermission[]>([]);
  const [groupNames, setGroupNames] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    // The pickers are a convenience: without them the tab still shows the
    // unfiltered tenant-level view.
    Promise.allSettled([
      // Every API and organization, not just the first page: the data
      // provider follows the checkpoint cursor for `meta.allRows`.
      dataProvider.getList<ResourceServer>("resource-servers", {
        ...LIST_PARAMS,
        meta: { allRows: true },
      }),
      dataProvider.getList<Organization>("organizations", {
        ...LIST_PARAMS,
        meta: { allRows: true },
      }),
    ]).then(([servers, orgs]) => {
      if (cancelled) return;
      if (servers.status === "fulfilled")
        setResourceServers(servers.value.data);
      if (orgs.status === "fulfilled") setOrganizations(orgs.value.data);
    });
    return () => {
      cancelled = true;
    };
  }, [dataProvider]);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const base = `users/${encodeURIComponent(userId)}`;
    const filter = {
      ...(audience !== ALL ? { audience } : {}),
      ...(organizationId !== ALL ? { organization_id: organizationId } : {}),
    };
    setLoading(true);
    setError(null);
    Promise.all([
      dataProvider.getList<EffectiveRole>(`${base}/effective-roles`, {
        ...LIST_PARAMS,
        // With an API picked, only the roles that grant something on it.
        filter,
      }),
      dataProvider.getList<EffectivePermission>(
        `${base}/effective-permissions`,
        { ...LIST_PARAMS, filter },
      ),
    ])
      .then(async ([roleResult, permissionResult]) => {
        const ids = groupIdsOf(roleResult.data, permissionResult.data);
        const groups = await Promise.allSettled(
          ids.map((id) => dataProvider.getOne<NamedRecord>("groups", { id })),
        );
        if (cancelled) return;
        const names = new Map<string, string>();
        groups.forEach((result, index) => {
          if (result.status === "fulfilled" && result.value.data.name) {
            names.set(ids[index], result.value.data.name);
          }
        });
        setRoles(roleResult.data);
        setPermissions(permissionResult.data);
        setGroupNames(names);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setRoles([]);
        setPermissions([]);
        setError(
          e instanceof Error && e.message
            ? e.message
            : "Could not load the user's effective access",
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [dataProvider, userId, audience, organizationId]);

  const roleNames = new Map(roles.map((role) => [role.id, role.name]));
  const serverNames = new Map(
    resourceServers.map((server) => [server.identifier, server.name]),
  );

  const groupLink = (groupId: string, depth: number | undefined) => (
    <>
      group{" "}
      <Link
        className="font-medium hover:underline"
        to={createPath({ resource: "groups", id: groupId, type: "edit" })}
      >
        {groupNames.get(groupId) ?? groupId}
      </Link>{" "}
      ({depthLabel(depth)})
    </>
  );

  const roleLink = (roleId: string) => (
    <Link
      className="font-medium hover:underline"
      to={createPath({ resource: "roles", id: roleId, type: "edit" })}
    >
      {roleNames.get(roleId) ?? roleId}
    </Link>
  );

  const renderPermissionSource = (source: PermissionSource, key: number) => {
    if (source.type === "direct")
      return <SourceBadge key={key}>Direct</SourceBadge>;
    return (
      <SourceBadge key={key}>
        <span>
          Role {roleLink(source.role_id)}
          {source.group_id ? (
            <> via {groupLink(source.group_id, source.depth)}</>
          ) : null}
        </span>
      </SourceBadge>
    );
  };

  const renderRoleSource = (source: RoleSource, key: number) => {
    if (source.type === "direct")
      return <SourceBadge key={key}>Direct</SourceBadge>;
    return (
      <SourceBadge key={key}>
        <span>Via {groupLink(source.group_id, source.depth)}</span>
      </SourceBadge>
    );
  };

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        The roles and permissions granted to this user: direct assignments plus
        roles inherited through the user&apos;s groups and the groups those are
        nested in. Pick an organization to add its assignments; without one,
        only tenant-level assignments apply.
      </p>
      <p className="text-sm text-muted-foreground">
        These are grants, not the contents of a token. Above an API&apos;s token
        size cap the token carries roles instead of permissions, an Action can
        change claims, and organization membership is not checked here, so a
        user who cannot sign in to an organization still shows its grants.
      </p>

      <div className="flex flex-wrap gap-4">
        <div className="space-y-1">
          <Label htmlFor="effective-audience">API</Label>
          <Select value={audience} onValueChange={setAudience}>
            <SelectTrigger id="effective-audience" className="w-72">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All APIs</SelectItem>
              {resourceServers.map((server) => (
                <SelectItem key={server.id} value={server.identifier}>
                  {server.name || server.identifier}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="effective-organization">Organization</Label>
          <Select value={organizationId} onValueChange={setOrganizationId}>
            <SelectTrigger id="effective-organization" className="w-72">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>
                No organization (tenant level)
              </SelectItem>
              {organizations.map((org) => (
                <SelectItem key={org.id} value={String(org.id)}>
                  {org.display_name || org.name || String(org.id)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : loading ? (
        <LoadingState />
      ) : (
        <>
          <section className="space-y-2">
            <h3 className="text-sm font-medium">Roles</h3>
            {roles.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                The user has no roles in this scope
              </p>
            ) : (
              <FramedTable>
                <TableHeader>
                  <TableRow>
                    <TableHead>Role</TableHead>
                    <TableHead>Granted by</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {roles.map((role) => (
                    <TableRow key={role.id}>
                      <TableCell>{roleLink(role.id)}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {role.sources.map(renderRoleSource)}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </FramedTable>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-medium">Permissions</h3>
            {permissions.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                The user has no permissions in this scope
              </p>
            ) : (
              <FramedTable>
                <TableHeader>
                  <TableRow>
                    <TableHead>API</TableHead>
                    <TableHead>Permission</TableHead>
                    <TableHead>Granted by</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {permissions.map((permission) => (
                    <TableRow key={permission.id}>
                      <TableCell>
                        {serverNames.get(
                          permission.resource_server_identifier,
                        ) || permission.resource_server_identifier}
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {permission.permission_name}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {permission.sources.map(renderPermissionSource)}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </FramedTable>
            )}
          </section>
        </>
      )}
    </div>
  );
}
