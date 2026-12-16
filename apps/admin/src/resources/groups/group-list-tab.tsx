import { useEffect, useState } from "react";
import { useCreatePath, useDataProvider, useNotify } from "ra-core";
import { Link } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { FramedTable } from "@/components/FramedTable";
import { GROUP_TYPE_LABELS, GroupRecord, allRows } from "./types";
import { LoadingState } from "@/components/states/LoadingState";
import { DateTime } from "@/components/DateTime";
import { IdValue } from "@/components/IdField";
import { EmptyState } from "@/components/states/EmptyState";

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
      .getList<GroupRecord>(path, allRows({ field: "name", order: "ASC" }))
      .then(({ data }) => setGroups(data))
      .catch(() => notify("Error loading groups", { type: "error" }))
      .finally(() => setLoading(false));
  }, [dataProvider, notify, path]);

  if (!path) return null;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">{description}</p>
      {loading ? (
        <LoadingState />
      ) : groups.length === 0 ? (
        <EmptyState compact title={emptyMessage} />
      ) : (
        <FramedTable>
          <TableHeader>
            <TableRow>
              <TableHead>ID</TableHead>
              <TableHead>Group</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Connection</TableHead>
              {showMembershipDate && <TableHead>Member since</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.map((group) => (
              <TableRow key={group.id}>
                <TableCell>
                  <IdValue value={group.id} />
                </TableCell>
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
                <TableCell>{group.connection_id || "—"}</TableCell>
                {showMembershipDate && (
                  <TableCell>
                    <DateTime value={group.membership_created_at} />
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </FramedTable>
      )}
    </div>
  );
}
