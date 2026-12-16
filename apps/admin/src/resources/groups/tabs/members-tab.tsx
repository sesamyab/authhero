import { useCallback, useEffect, useState } from "react";
import { SearchField } from "@/components/SearchField";
import {
  useCreatePath,
  useDataProvider,
  useNotify,
  useRecordContext,
} from "ra-core";
import { Link } from "react-router-dom";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { DateTime } from "@/components/DateTime";
import { EmptyState } from "@/components/states/EmptyState";
import { TabToolbar } from "@/components/TabToolbar";

interface MemberRecord {
  id: string;
  member_type: "user" | "group";
  created_at?: string;
}

interface UserSummary {
  id?: string;
  user_id?: string;
  email?: string;
  phone_number?: string;
  connection?: string;
}

const PAGE_SIZE = 25;
// POST/DELETE /groups/{id}/members take 1–100 ids per request.
const MEMBERS_PER_REQUEST = 100;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function AddMembersDialog({
  groupId,
  memberIds,
  onAdded,
}: {
  groupId: string;
  memberIds: Set<string>;
  onAdded: () => void;
}) {
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<UserSummary[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const handleClose = () => {
    setOpen(false);
    setSearch("");
    setResults([]);
    setSelected(new Set());
  };

  const doSearch = async () => {
    if (!search.trim()) return;
    setSearching(true);
    try {
      const { data } = await dataProvider.getList<UserSummary & { id: string }>(
        "users",
        {
          pagination: { page: 1, perPage: 25 },
          sort: { field: "email", order: "ASC" },
          filter: { q: search },
        },
      );
      setResults(data);
    } catch (error) {
      notify(withErrorMessage("Error searching for users", error), {
        type: "error",
      });
    } finally {
      setSearching(false);
    }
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
    try {
      for (const members of chunk(Array.from(selected), MEMBERS_PER_REQUEST)) {
        await dataProvider.create(`groups/${groupId}/members`, {
          data: { members },
        });
      }
      notify(`Added ${selected.size} member(s)`, { type: "success" });
      handleClose();
      onAdded();
    } catch (error) {
      notify(withErrorMessage("Error adding members", error), {
        type: "error",
      });
    }
  };

  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        <Plus className="h-4 w-4 mr-1" />
        Add members
      </Button>
      <Dialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(true) : handleClose())}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Add members</DialogTitle>
          </DialogHeader>
          <div className="flex gap-2">
            <SearchField
              aria-label="Search by email"
              placeholder="Search by email"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  doSearch();
                }
              }}
            />
            <Button
              type="button"
              variant="outline"
              onClick={doSearch}
              disabled={searching || !search.trim()}
            >
              Search
            </Button>
          </div>
          <div className="max-h-72 overflow-auto border rounded-md">
            {searching ? (
              <p className="p-4 text-sm text-muted-foreground">Searching…</p>
            ) : results.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">
                {search ? "No users found" : "Search for users to add"}
              </p>
            ) : (
              <ul className="divide-y">
                {results.map((u) => {
                  const userId = String(u.user_id ?? u.id);
                  const already = memberIds.has(userId);
                  return (
                    <li key={userId} className="flex items-start gap-2 p-2">
                      <Checkbox
                        id={`group-member-${userId}`}
                        checked={already || selected.has(userId)}
                        disabled={already}
                        onCheckedChange={() => toggle(userId)}
                      />
                      <label
                        htmlFor={`group-member-${userId}`}
                        className="flex-1 cursor-pointer"
                      >
                        <div className="text-sm font-medium">
                          {u.email || u.phone_number || userId}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          ID: {userId}
                          {u.connection ? ` · ${u.connection}` : ""}
                          {already ? " · already a member" : ""}
                        </div>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={handleClose}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleAdd}
              disabled={selected.size === 0}
            >
              Add {selected.size > 0 ? `${selected.size} ` : ""}member(s)
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function MembersTab() {
  const record = useRecordContext<GroupRecord>();
  const { confirm, confirmDialog } = useConfirm();
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const createPath = useCreatePath();
  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [emails, setEmails] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(0);
  const groupId = record?.id;
  const editable = record?.type === "tenant";

  const load = useCallback(async () => {
    if (!groupId) return;
    setLoading(true);
    try {
      const { data } = await dataProvider.getList<MemberRecord>(
        `groups/${groupId}/members`,
        allRows({ field: "id", order: "ASC" }),
      );
      // Child groups come back in the same list (#1883 phase 2); they are
      // managed on the Nesting tab.
      setMembers(data.filter((member) => member.member_type !== "group"));
    } catch (error) {
      notify(withErrorMessage("Error loading members", error), {
        type: "error",
      });
    } finally {
      setLoading(false);
    }
  }, [dataProvider, notify, groupId]);

  useEffect(() => {
    load();
  }, [load]);

  const pageCount = Math.max(1, Math.ceil(members.length / PAGE_SIZE));
  // A refresh can shrink the list (removing the last member of the last
  // page), so the selected page is clamped to the pages that still exist.
  const currentPage = Math.min(page, pageCount - 1);
  const visible = members.slice(
    currentPage * PAGE_SIZE,
    (currentPage + 1) * PAGE_SIZE,
  );

  // Resolve emails for the visible page only.
  const visibleKey = visible.map((m) => m.id).join("\n");
  useEffect(() => {
    const ids = visibleKey ? visibleKey.split("\n") : [];
    if (ids.length === 0) return;
    let cancelled = false;
    (async () => {
      const resolved: Record<string, string> = {};
      await Promise.all(
        ids.map(async (id) => {
          try {
            const { data } = await dataProvider.getOne<
              UserSummary & { id: string }
            >("users", { id });
            resolved[id] = data.email || data.phone_number || "";
          } catch {
            resolved[id] = "";
          }
        }),
      );
      if (!cancelled) setEmails((prev) => ({ ...prev, ...resolved }));
    })();
    return () => {
      cancelled = true;
    };
  }, [visibleKey, dataProvider]);

  const handleRemove = async (userId: string) => {
    if (!groupId) return;
    const ok = await confirm({
      title: "Remove this member from the group?",
      content: "The user loses the roles the group grants.",
      confirmLabel: "Remove",
    });
    if (!ok) return;
    try {
      await dataProvider.delete(`groups/${groupId}/members`, {
        id: userId,
        previousData: { id: userId },
      });
      notify("Member removed", { type: "success" });
      load();
    } catch (error) {
      notify(withErrorMessage("Error removing member", error), {
        type: "error",
      });
    }
  };

  if (!groupId) return null;

  return (
    <div className="flex flex-col gap-4">
      {editable ? (
        <TabToolbar
          actions={
            <AddMembersDialog
              groupId={groupId}
              memberIds={new Set(members.map((m) => m.id))}
              onAdded={load}
            />
          }
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          Members of this group are provisioned by its connection, over SCIM or
          directory sync, and cannot be changed here.
        </p>
      )}
      {loading ? (
        <LoadingState />
      ) : members.length === 0 ? (
        <EmptyState compact title="No members" />
      ) : (
        <>
          <FramedTable>
            <TableHeader>
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Added</TableHead>
                {editable && <TableHead className="w-12" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((member) => (
                <TableRow key={member.id}>
                  <TableCell className="font-mono text-xs">
                    <Link
                      className="text-primary hover:underline"
                      to={createPath({
                        resource: "users",
                        id: member.id,
                        type: "edit",
                      })}
                    >
                      {member.id}
                    </Link>
                  </TableCell>
                  <TableCell>{emails[member.id] || "—"}</TableCell>
                  <TableCell>
                    <DateTime value={member.created_at} />
                  </TableCell>
                  {editable && (
                    <TableCell>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="Remove member"
                        onClick={() => handleRemove(member.id)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </FramedTable>
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>
              {members.length} member{members.length === 1 ? "" : "s"}
            </span>
            {pageCount > 1 && (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={currentPage === 0}
                  onClick={() => setPage(currentPage - 1)}
                >
                  Previous
                </Button>
                <span>
                  Page {currentPage + 1} of {pageCount}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={currentPage + 1 >= pageCount}
                  onClick={() => setPage(currentPage + 1)}
                >
                  Next
                </Button>
              </div>
            )}
          </div>
        </>
      )}
      {confirmDialog}
    </div>
  );
}
