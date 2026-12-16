import { useCallback, useEffect, useState } from "react";
import {
  useCreatePath,
  useDataProvider,
  useNotify,
  useRecordContext,
  useRefresh,
} from "ra-core";
import { useFormContext, type UseFormReturn } from "react-hook-form";
import { Link } from "react-router-dom";
import { Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { hasDirtyField } from "@/components/admin/simple-form";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { FramedTable } from "@/components/FramedTable";
import { GroupPickerDialog } from "../group-picker-dialog";
import { GROUP_TYPE_LABELS, GroupRecord, allRows } from "../types";
import { useConfirm } from "@/components/useConfirm";
import { LoadingState } from "@/components/states/LoadingState";
import { withErrorMessage, getErrorMessage } from "@/utils/errorMessage";
import { TabToolbar } from "@/components/TabToolbar";

interface MemberRecord {
  id: string;
  member_type: "user" | "group";
}

/**
 * Whether the group's edit form holds unsaved changes, by the same check as
 * the form's save toolbar: a field in `dirtyFields`, not `isDirty` alone,
 * which stays true for a field the record lacks after an edit was undone.
 * False outside a form (the context is then null).
 */
function useHasUnsavedEdits(): boolean {
  const form: UseFormReturn | null = useFormContext();
  if (!form) return false;
  // Both are read: react-hook-form only tracks what is read.
  const { isDirty, dirtyFields } = form.formState;
  return isDirty && hasDirtyField(dirtyFields);
}

/**
 * Nested groups (#1883 phase 2, an AuthHero extension). Members of a group
 * inherit the roles of every group above it. Any group can sit in a tenant
 * group; only tenant groups can contain other groups.
 */
export function NestingTab() {
  const record = useRecordContext<GroupRecord>();
  const { confirm, confirmDialog } = useConfirm();
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const refresh = useRefresh();
  const createPath = useCreatePath();
  // Moving the group refreshes the record, which resets the shared edit
  // form: unsaved Details edits would be lost, so they must be saved first.
  const hasUnsavedEdits = useHasUnsavedEdits();
  const [parent, setParent] = useState<GroupRecord | null>(null);
  const [children, setChildren] = useState<GroupRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [pickParent, setPickParent] = useState(false);
  const [pickChildren, setPickChildren] = useState(false);
  const groupId = record?.id;
  const parentId = record?.parent_id ?? null;
  const canHaveChildren = record?.type === "tenant";

  /** Reload the parent and child groups; false when that failed. */
  const load = useCallback(async (): Promise<boolean> => {
    if (!groupId) return false;
    setLoading(true);
    try {
      const [parentRecord, childRecords] = await Promise.all([
        parentId
          ? dataProvider
              .getOne<GroupRecord>("groups", { id: parentId })
              .then(({ data }) => data)
          : Promise.resolve(null),
        canHaveChildren
          ? dataProvider
              .getList<MemberRecord>(
                `groups/${groupId}/members`,
                allRows({ field: "id", order: "ASC" }),
              )
              .then(({ data }) =>
                Promise.all(
                  data
                    .filter((member) => member.member_type === "group")
                    .map(({ id }) =>
                      dataProvider
                        .getOne<GroupRecord>("groups", { id })
                        .then((result) => result.data),
                    ),
                ),
              )
          : Promise.resolve([]),
      ]);
      setParent(parentRecord);
      setChildren(
        [...childRecords].sort((a, b) => a.name.localeCompare(b.name)),
      );
      return true;
    } catch (error) {
      notify(withErrorMessage("Error loading nested groups", error), {
        type: "error",
      });
      return false;
    } finally {
      setLoading(false);
    }
  }, [dataProvider, notify, groupId, parentId, canHaveChildren]);

  useEffect(() => {
    load();
  }, [load]);

  if (!record || !groupId) return null;

  const childIds = new Set(children.map((child) => child.id));

  const moveTo = async (newParentId: string | null) => {
    try {
      await dataProvider.update<GroupRecord>("groups", {
        id: groupId,
        data: { parent_id: newParentId },
        previousData: record,
      });
      notify(newParentId ? "Group moved" : "Group moved to the top level", {
        type: "success",
      });
      refresh();
    } catch (error) {
      notify(getErrorMessage(error, "Error moving the group"), {
        type: "error",
      });
    }
  };

  const addChildren = async (ids: string[]) => {
    try {
      await dataProvider.create(`groups/${groupId}/members`, {
        data: { members: ids },
      });
      notify(`Added ${ids.length} child group(s)`, { type: "success" });
      await load();
    } catch (error) {
      // The API nests the groups one at a time, so the ones before a failure
      // may have been added: reload, and only call the list current when
      // that worked.
      const message = getErrorMessage(error, "Error adding child groups");
      const reloaded = await load();
      notify(
        ids.length > 1
          ? `${message.replace(/\.$/, "")}. Some of the groups may have been added; ${
              reloaded
                ? "the list shows the current child groups."
                : "reload the page to see the current child groups."
            }`
          : message,
        { type: "error" },
      );
    }
  };

  const removeChild = async (childId: string) => {
    const ok = await confirm({
      title: "Remove this group from the parent?",
      content: "Its members lose the roles inherited through this group.",
      confirmLabel: "Remove",
    });
    if (!ok) return;
    try {
      await dataProvider.delete(`groups/${groupId}/members`, {
        id: childId,
        previousData: { id: childId },
      });
      notify("Child group moved to the top level", { type: "success" });
      await load();
    } catch (error) {
      notify(getErrorMessage(error, "Error removing the child group"), {
        type: "error",
      });
    }
  };

  const groupLink = (group: GroupRecord) => (
    <Link
      className="text-primary hover:underline"
      to={createPath({ resource: "groups", id: group.id, type: "edit" })}
    >
      {group.name}
    </Link>
  );

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <h3 className="text-base font-semibold">Parent group</h3>
        <p className="text-sm text-muted-foreground">
          Members of this group also get the roles of the group it sits in, and
          of every group above that.
        </p>
        {loading ? (
          <LoadingState />
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm">
              {parent ? groupLink(parent) : "None (top level)"}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={hasUnsavedEdits}
              onClick={() => setPickParent(true)}
            >
              {parent ? "Change parent" : "Nest in a group"}
            </Button>
            {parent && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={hasUnsavedEdits}
                onClick={() => moveTo(null)}
              >
                Move to the top level
              </Button>
            )}
          </div>
        )}
        {hasUnsavedEdits && (
          <p className="text-sm text-muted-foreground">
            Save or discard your changes to this group before moving it.
          </p>
        )}
      </section>

      {canHaveChildren && (
        <section className="flex flex-col gap-3">
          <h3 className="text-base font-semibold">Child groups</h3>
          <TabToolbar
            actions={
              <Button type="button" onClick={() => setPickChildren(true)}>
                <Plus className="h-4 w-4 mr-1" />
                Add child groups
              </Button>
            }
          >
            <p className="text-sm text-muted-foreground">
              Members of these groups get this group&apos;s roles too. Deleting
              this group is refused while it has child groups; move them out
              first.
            </p>
          </TabToolbar>
          {loading ? (
            <LoadingState />
          ) : children.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4">
              No child groups
            </p>
          ) : (
            <FramedTable>
              <TableHeader>
                <TableRow>
                  <TableHead>Group</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>ID</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {children.map((child) => (
                  <TableRow key={child.id}>
                    <TableCell>{groupLink(child)}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">
                        {GROUP_TYPE_LABELS[child.type] ?? child.type}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {child.id}
                    </TableCell>
                    <TableCell>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove ${child.name} from this group`}
                        onClick={() => removeChild(child.id)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </FramedTable>
          )}
        </section>
      )}

      <GroupPickerDialog
        open={pickParent}
        onOpenChange={setPickParent}
        title="Nest in a group"
        description="Only tenant groups can contain other groups. Moving a group moves everything below it."
        confirmLabel="Move here"
        eligible={(group) => {
          if (group.id === groupId) return { ok: false, reason: "this group" };
          if (group.id === parentId)
            return { ok: false, reason: "current parent" };
          if (group.type !== "tenant")
            return { ok: false, reason: "only tenant groups contain groups" };
          if (childIds.has(group.id))
            return { ok: false, reason: "nested in this group" };
          return { ok: true };
        }}
        onPick={async ([id]) => {
          if (id) await moveTo(id);
        }}
      />
      {canHaveChildren && (
        <GroupPickerDialog
          open={pickChildren}
          onOpenChange={setPickChildren}
          title="Add child groups"
          description="A group can be in one parent group at a time."
          confirmLabel="Add"
          multiple
          eligible={(group) => {
            if (group.id === groupId)
              return { ok: false, reason: "this group" };
            if (childIds.has(group.id))
              return { ok: false, reason: "already a child" };
            if (group.id === parentId)
              return { ok: false, reason: "this group's parent" };
            if (group.parent_id)
              return { ok: false, reason: "already nested in another group" };
            return { ok: true };
          }}
          onPick={addChildren}
        />
      )}
      {confirmDialog}
    </div>
  );
}
