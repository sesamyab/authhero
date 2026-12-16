import { useCallback, useEffect, useRef, useState } from "react";
import { useDataProvider, useNotify, useRecordContext } from "ra-core";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SelectionList } from "@/components/SelectionList";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { GroupRecord, allRows } from "../types";
import { useConfirm } from "@/components/useConfirm";
import { LoadingState } from "@/components/states/LoadingState";
import { withErrorMessage } from "@/utils/errorMessage";
import { IdValue } from "@/components/IdField";
import { EmptyState } from "@/components/states/EmptyState";
import { TabToolbar } from "@/components/TabToolbar";

interface RoleRecord {
  id: string;
  name?: string;
  description?: string;
}

interface OrganizationRecord {
  id: string;
  name?: string;
  display_name?: string;
}

const TENANT_SCOPE = "__tenant__";
// POST/DELETE group roles take 1–10 role ids per request, as in Auth0.
const ROLES_PER_REQUEST = 10;

/** Key of one group and scope, for its loaded roles and its requests. */
function scopeKey(groupId: string, scope: string): string {
  return `${groupId}\u0000${scope}`;
}

function rolesPath(groupId: string, scope: string): string {
  return scope === TENANT_SCOPE
    ? `groups/${groupId}/roles`
    : `organizations/${scope}/groups/${groupId}/roles`;
}

function AddRolesDialog({
  groupId,
  scope,
  assigned,
  onAdded,
}: {
  groupId: string;
  scope: string;
  assigned: Set<string>;
  onAdded: () => void;
}) {
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const [open, setOpen] = useState(false);
  const [roles, setRoles] = useState<RoleRecord[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    dataProvider
      .getList<RoleRecord>("roles", {
        pagination: { page: 1, perPage: 1000 },
        sort: { field: "name", order: "ASC" },
        filter: {},
      })
      .then(({ data }) => setRoles(data))
      .catch(() => notify("Error loading roles", { type: "error" }))
      .finally(() => setLoading(false));
  }, [open, dataProvider, notify]);

  const handleClose = () => {
    setOpen(false);
    setSelected(new Set());
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleAdd = async () => {
    if (selected.size === 0) return;
    const ids = Array.from(selected);
    try {
      for (let i = 0; i < ids.length; i += ROLES_PER_REQUEST) {
        await dataProvider.create(rolesPath(groupId, scope), {
          data: { roles: ids.slice(i, i + ROLES_PER_REQUEST) },
        });
      }
      notify(`${ids.length} role(s) added`, { type: "success" });
      handleClose();
      onAdded();
    } catch (error) {
      notify(withErrorMessage("Error adding roles", error), { type: "error" });
    }
  };

  const available = roles.filter((r) => !assigned.has(r.id));

  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        <Plus className="h-4 w-4 mr-1" />
        Add roles
      </Button>
      <Dialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(true) : handleClose())}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Add roles</DialogTitle>
          </DialogHeader>
          <SelectionList
            items={available.map((r) => ({
              key: r.id,
              primary: r.name || r.id,
              secondary: r.description,
              searchText: [r.name, r.description, r.id]
                .filter(Boolean)
                .join(" "),
            }))}
            selected={selected}
            onToggle={toggle}
            loading={loading}
            emptyMessage={<>The group already has every role in this scope.</>}
            searchPlaceholder="Search roles"
            idPrefix="group-role"
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={handleClose}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleAdd}
              disabled={selected.size === 0}
            >
              Add {selected.size > 0 ? `${selected.size} ` : ""}role(s)
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Roles assigned to a group, per scope. Tenant roles reach every token of
 * the group's members; organization roles only tokens issued for that
 * organization, and only to members who belong to it.
 */
export function RolesTab() {
  const record = useRecordContext<GroupRecord>();
  const { confirm, confirmDialog } = useConfirm();
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const [scope, setScope] = useState(TENANT_SCOPE);
  const [organizations, setOrganizations] = useState<OrganizationRecord[]>([]);
  // Roles per group and scope. Requests are counted per group and scope too,
  // so a refresh of one scope (say, after a removal that resolves once
  // another scope is selected) never discards the load of another; only the
  // newest request of a scope may set its roles.
  const [loaded, setLoaded] = useState<Record<string, RoleRecord[]>>({});
  const latestRequest = useRef(new Map<string, number>());
  const groupId = record?.id;

  useEffect(() => {
    dataProvider
      .getList<OrganizationRecord>(
        "organizations",
        allRows({ field: "name", order: "ASC" }),
      )
      .then(({ data }) => setOrganizations(data))
      .catch(() => {
        // Organization roles are optional; the tenant scope still works.
      });
  }, [dataProvider]);

  const load = useCallback(
    async (forGroup: string, forScope: string) => {
      const key = scopeKey(forGroup, forScope);
      const request = (latestRequest.current.get(key) ?? 0) + 1;
      latestRequest.current.set(key, request);
      const isLatest = () => latestRequest.current.get(key) === request;
      let roles: RoleRecord[];
      try {
        const { data } = await dataProvider.getList<RoleRecord>(
          rolesPath(forGroup, forScope),
          allRows({ field: "name", order: "ASC" }),
        );
        roles = data;
      } catch (error) {
        if (!isLatest()) return;
        notify(withErrorMessage("Error loading roles", error), {
          type: "error",
        });
        roles = [];
      }
      if (!isLatest()) return;
      setLoaded((prev) => ({ ...prev, [key]: roles }));
    },
    [dataProvider, notify],
  );

  // Selecting a scope shows "Loading" until its roles are read afresh.
  useEffect(() => {
    if (!groupId) return;
    const key = scopeKey(groupId, scope);
    setLoaded((prev) => {
      if (!(key in prev)) return prev;
      const rest = { ...prev };
      delete rest[key];
      return rest;
    });
    load(groupId, scope);
  }, [load, groupId, scope]);

  // What is shown, and what removals target, is only ever the data loaded
  // for the selected group and scope.
  const currentRoles = groupId ? loaded[scopeKey(groupId, scope)] : undefined;
  const current =
    groupId && currentRoles ? { groupId, scope, roles: currentRoles } : null;
  const roles = current?.roles ?? [];

  const handleRemove = async (role: RoleRecord) => {
    if (!current) return;
    const ok = await confirm({
      title: "Remove this role from the group?",
      content: "Members lose the permissions the role grants.",
      confirmLabel: "Remove",
    });
    if (!ok) return;
    const { groupId: forGroup, scope: forScope } = current;
    try {
      await dataProvider.delete(rolesPath(forGroup, forScope), {
        id: role.id,
        previousData: role,
      });
      notify("Role removed", { type: "success" });
      load(forGroup, forScope);
    } catch (error) {
      notify(withErrorMessage("Error removing role", error), { type: "error" });
    }
  };

  if (!groupId) return null;

  return (
    <div className="flex flex-col gap-4">
      <TabToolbar
        actions={
          current ? (
            <AddRolesDialog
              key={current.scope}
              groupId={current.groupId}
              scope={current.scope}
              assigned={new Set(roles.map((r) => r.id))}
              onAdded={() => load(current.groupId, current.scope)}
            />
          ) : (
            <Button type="button" disabled>
              <Plus className="h-4 w-4 mr-1" />
              Add roles
            </Button>
          )
        }
      >
        <Select value={scope} onValueChange={setScope}>
          <SelectTrigger className="w-72">
            <SelectValue placeholder="Scope" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={TENANT_SCOPE}>Tenant (all tokens)</SelectItem>
            {organizations.map((o) => (
              <SelectItem key={o.id} value={o.id}>
                {o.display_name || o.name || o.id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </TabToolbar>
      <p className="text-sm text-muted-foreground">
        {scope === TENANT_SCOPE
          ? "Tenant roles are added to every token of the group's members."
          : "Organization roles are added only to tokens issued for this organization, and only for members of the group who belong to it."}
      </p>
      {!current ? (
        <LoadingState />
      ) : roles.length === 0 ? (
        <EmptyState compact title="No roles assigned" />
      ) : (
        <FramedTable>
          <TableHeader>
            <TableRow>
              <TableHead>ID</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Description</TableHead>
              <TableHead className="w-12" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {roles.map((role) => (
              <TableRow key={role.id}>
                <TableCell>
                  <IdValue value={role.id} />
                </TableCell>
                <TableCell>{role.name}</TableCell>
                <TableCell>{role.description || "—"}</TableCell>
                <TableCell>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Remove role"
                    onClick={() => handleRemove(role)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </FramedTable>
      )}
      {confirmDialog}
    </div>
  );
}
