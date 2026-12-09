import { useEffect, useState } from "react";
import { useCreatePath, useDataProvider, useNotify } from "ra-core";
import { Link } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ALL_ROWS, GROUP_TYPE_LABELS, GroupRecord } from "./types";

/**
 * Read-only list of groups from a nested endpoint, such as
 * `users/{id}/groups` or `roles/{id}/groups`. Membership and role
 * assignments are managed on the group page.
 */
export function GroupListTab({
  path,
  description,
  emptyMessage,
  showMembershipDate = false,
}: {
  path: string | undefined;
  description: string;
  emptyMessage: string;
  showMembershipDate?: boolean;
}) {
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const createPath = useCreatePath();
  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!path) return;
    setLoading(true);
    dataProvider
      .getList<GroupRecord>(path, {
        pagination: ALL_ROWS,
        sort: { field: "name", order: "ASC" },
        filter: {},
      })
      .then(({ data }) => setGroups(data))
      .catch(() => notify("Error loading groups", { type: "error" }))
      .finally(() => setLoading(false));
  }, [dataProvider, notify, path]);

  if (!path) return null;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">{description}</p>
      {loading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : groups.length === 0 ? (
        <p className="text-sm text-muted-foreground py-4">{emptyMessage}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Group</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Connection</TableHead>
              {showMembershipDate && <TableHead>Member since</TableHead>}
              <TableHead>ID</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.map((group) => (
              <TableRow key={group.id}>
                <TableCell>
                  <Link
                    className="text-primary hover:underline"
                    to={createPath({
                      resource: "groups",
                      id: group.id,
                      type: "edit",
                    })}
                  >
                    {group.name}
                  </Link>
                </TableCell>
                <TableCell>
                  <Badge variant="secondary">
                    {GROUP_TYPE_LABELS[group.type] ?? group.type}
                  </Badge>
                </TableCell>
                <TableCell>{group.connection_id || "-"}</TableCell>
                {showMembershipDate && (
                  <TableCell>
                    {group.membership_created_at
                      ? new Date(group.membership_created_at).toLocaleString()
                      : "-"}
                  </TableCell>
                )}
                <TableCell className="font-mono text-xs">{group.id}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
