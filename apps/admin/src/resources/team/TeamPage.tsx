import { useCallback, useEffect, useRef, useState } from "react";
import { SearchField } from "@/components/SearchField";
import { useDataProvider, useGetIdentity, useNotify } from "ra-core";
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Mail,
  Pencil,
  Plus,
  Trash2,
  UsersRound,
} from "lucide-react";
import type {
  AuthHeroDataProvider,
  TeamChangeResult,
  TeamInvitationRecord,
  TeamMemberRecord,
  TeamRequestRecord,
  TeamRoleRecord,
} from "../../auth0DataProvider";
import { TeamRequestsCard } from "./TeamRequestsCard";
import { memberInitials, memberLabel } from "./memberDisplay";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { FramedTable } from "@/components/FramedTable";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { PageHeader } from "@/components/PageHeader";
import { useConfirm } from "@/components/useConfirm";
import { EmptyState } from "@/components/states/EmptyState";
import { ErrorState } from "@/components/states/ErrorState";
import { LoadingState } from "@/components/states/LoadingState";
import { httpStatusOf } from "@/utils/httpStatus";
import { withErrorMessage } from "@/utils/errorMessage";
import { DateTime } from "@/components/DateTime";

/** How often the page looks again while a team change is waiting. */
const REQUEST_POLL_MS = 5000;
/** Members per page. */
export const TEAM_PAGE_SIZE = 25;
/** How long the search waits after the last keystroke. */
const SEARCH_DEBOUNCE_MS = 300;

/** A plain shape check; the server still decides. */
export function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/**
 * Says what a team write did: made at once, or registered for the control
 * plane to carry out (issue #1550). `done` is the message for the first.
 */
function notifyChange(
  notify: ReturnType<typeof useNotify>,
  result: TeamChangeResult | TeamChangeResult[],
  done: string,
  requested: string,
) {
  const asked = (Array.isArray(result) ? result : [result]).some(
    (r) => r.requested,
  );
  notify(asked ? requested : done, { type: asked ? "info" : "success" });
}

/** Whether `member` is the signed-in user, whose identity id is the email. */
function isSelf(member: TeamMemberRecord, identityId: unknown): boolean {
  return (
    typeof identityId === "string" &&
    !!identityId &&
    !!member.email &&
    member.email.toLowerCase() === identityId.toLowerCase()
  );
}

/**
 * Per-tenant "Team" page (#1137). Lets a tenant admin manage who administers
 * this tenant — invite colleagues by email, remove admins, and edit each
 * admin's roles — without a control-plane login.
 *
 * A tenant's team is a control-plane organization, so its members are
 * control-plane users, not this tenant's end users. That is why there is no
 * "add an existing user" search here (the tenant shard can't enumerate
 * control-plane users): the way in is an email invitation, which provisions the
 * control-plane user on acceptance. Everything talks to `/api/v2/tenant-members`,
 * where the server pins the organization to the caller's token.
 */
export function TeamPage() {
  const dataProvider = useDataProvider<AuthHeroDataProvider>();
  const notify = useNotify();
  const { identity } = useGetIdentity();
  const { confirm, confirmDialog } = useConfirm();

  const [members, setMembers] = useState<TeamMemberRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [invitations, setInvitations] = useState<TeamInvitationRecord[]>([]);
  const [invitationsFailed, setInvitationsFailed] = useState(false);
  const [assignableRoles, setAssignableRoles] = useState<TeamRoleRecord[]>([]);
  const [rolesFailed, setRolesFailed] = useState(false);
  const [requests, setRequests] = useState<TeamRequestRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [editing, setEditing] = useState<TeamMemberRecord | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);

  // Each load takes a number, and only the newest may write: the poll and a
  // refresh after a write can overlap, and an older answer arriving last must
  // not put old data back.
  const latestLoad = useRef(0);

  // The search waits for typing to pause, and starts again from page one.
  useEffect(() => {
    if (search === query) return;
    const timer = setTimeout(() => {
      setQuery(search);
      setPage(0);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search, query]);

  // `quiet` refreshes without the spinner, for the poll.
  const load = useCallback(
    async (quiet = false) => {
      const mine = ++latestLoad.current;
      if (!quiet) setLoading(true);
      try {
        const [memberResult, invites, roles, asked] = await Promise.all([
          dataProvider.listTeamMembers({
            page,
            perPage: TEAM_PAGE_SIZE,
            q: query.trim() || undefined,
          }),
          dataProvider.listTeamInvitations().catch(() => null),
          dataProvider.listAssignableTeamRoles().catch(() => null),
          // A server that does not register changes as requests has none. A
          // failed read is `null`, so a poll that fails keeps what it showed.
          dataProvider.listTeamRequests({ perPage: 20 }).catch(() => null),
        ]);
        if (mine !== latestLoad.current) return;
        setLoadError(null);
        setMembers(memberResult.members);
        setTotal(memberResult.total ?? memberResult.members.length);
        // A failed side read keeps what was shown and says so, rather than
        // looking like "no invitations" or "no roles".
        if (invites) setInvitations(invites);
        setInvitationsFailed(invites === null);
        if (roles) setAssignableRoles(roles);
        setRolesFailed(roles === null);
        if (asked) setRequests(asked);
        else if (!quiet) setRequests([]);
      } catch (error) {
        // A failed poll keeps the page as it is; a real load shows the error.
        if (!quiet && mine === latestLoad.current) setLoadError(error);
      } finally {
        // A newer load ends the spinner itself; an older one must not.
        if (mine === latestLoad.current) setLoading(false);
      }
    },
    [dataProvider, page, query],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // The control plane carries a request out later: keep looking while one is
  // waiting, so the lists catch up without a reload.
  const anyPending = requests.some((r) => r.status === "pending");
  useEffect(() => {
    if (!anyPending) return;
    const timer = setInterval(() => void load(true), REQUEST_POLL_MS);
    return () => clearInterval(timer);
  }, [anyPending, load]);

  const handleRemove = async (member: TeamMemberRecord) => {
    const ok = await confirm({
      title: `Remove ${memberLabel(member)} from the team?`,
      content: "They can no longer administer this tenant.",
      confirmLabel: "Remove",
    });
    if (!ok) return;
    try {
      const result = await dataProvider.removeTeamMembers([member.user_id]);
      notifyChange(
        notify,
        result,
        "Member removed",
        "Removal requested. It is done once the control plane has carried it out.",
      );
      void load();
    } catch (error) {
      notify(withErrorMessage("Error removing member", error), {
        type: "error",
      });
    }
  };

  const handleRevoke = async (invitation: TeamInvitationRecord) => {
    const ok = await confirm({
      title: `Revoke the invitation for ${invitation.invitee?.email || "this person"}?`,
      content: "The invitation link stops working.",
      confirmLabel: "Revoke",
    });
    if (!ok) return;
    try {
      const result = await dataProvider.revokeTeamInvitation(invitation.id);
      notifyChange(
        notify,
        result,
        "Invitation revoked",
        "Revocation requested. It is done once the control plane has carried it out.",
      );
      void load();
    } catch (error) {
      notify(withErrorMessage("Error revoking invitation", error), {
        type: "error",
      });
    }
  };

  // The server only mounts the team API where tenant members are managed
  // through the control plane; elsewhere this page has nothing to show.
  const status = httpStatusOf(loadError);
  if (loadError && (status === 404 || status === 501)) {
    return (
      <div className="space-y-6">
        <PageHeader title="Team" />
        <EmptyState
          icon={UsersRound}
          title="Team management is not available here"
          description="This server does not manage tenant administrators through a control plane, so there is no team to show."
        />
      </div>
    );
  }

  const pageCount = Math.max(1, Math.ceil(total / TEAM_PAGE_SIZE));
  const searching = query.trim().length > 0;
  const onlyMember = !searching && total <= 1;

  return (
    <div className="max-w-5xl space-y-6">
      <PageHeader
        title="Team"
        description="People who can administer this tenant."
        actions={
          <Button type="button" onClick={() => setInviteOpen(true)}>
            <Mail className="mr-1 h-4 w-4" />
            Invite member
          </Button>
        }
      />

      <Card>
        <CardContent className="space-y-4">
          <SearchField
            wrapperClassName="max-w-sm"
            aria-label="Search members"
            placeholder="Search by name or email"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />

          {loading ? (
            <LoadingState label="Loading team members" />
          ) : loadError ? (
            <ErrorState
              title="Could not load the team"
              error={loadError}
              onRetry={() => void load()}
            />
          ) : members.length === 0 ? (
            searching ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                No members match “{query.trim()}”.
              </p>
            ) : (
              <EmptyState
                compact
                icon={UsersRound}
                title="No team members yet"
                description="Invite a colleague by email to let them administer this tenant."
              />
            )
          ) : (
            <>
              <FramedTable>
                <TableHeader>
                  <TableRow>
                    <TableHead>Member</TableHead>
                    <TableHead>Roles</TableHead>
                    <TableHead className="w-24 text-right">
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {members.map((member) => {
                    const self = isSelf(member, identity?.id);
                    const removeBlocked = self
                      ? "You cannot remove yourself"
                      : onlyMember
                        ? "The team needs at least one member"
                        : null;
                    return (
                      <TableRow key={member.user_id}>
                        <TableCell>
                          <div className="flex items-center gap-3">
                            <Avatar className="h-8 w-8">
                              {member.picture ? (
                                <AvatarImage src={member.picture} alt="" />
                              ) : null}
                              <AvatarFallback>
                                {memberInitials(member)}
                              </AvatarFallback>
                            </Avatar>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 text-sm font-medium">
                                <span className="truncate">
                                  {memberLabel(member)}
                                </span>
                                {self ? (
                                  <Badge variant="outline">You</Badge>
                                ) : null}
                              </div>
                              {member.email && member.name ? (
                                <div className="truncate text-xs text-muted-foreground">
                                  {member.email}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {member.roles.length === 0 ? (
                              <span className="text-xs text-muted-foreground">
                                No roles
                              </span>
                            ) : (
                              member.roles.map((role) => (
                                <Badge key={role.id} variant="secondary">
                                  {role.name || role.id}
                                </Badge>
                              ))
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-right">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={`Edit roles of ${memberLabel(member)}`}
                            onClick={() => setEditing(member)}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={
                              removeBlocked ?? `Remove ${memberLabel(member)}`
                            }
                            title={removeBlocked ?? undefined}
                            disabled={!!removeBlocked}
                            onClick={() => handleRemove(member)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </FramedTable>
              {pageCount > 1 ? (
                <div className="flex flex-wrap items-center justify-end gap-2 text-sm">
                  <span className="text-muted-foreground">
                    Page {page + 1} of {pageCount}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={page === 0}
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                  >
                    <ChevronLeft className="h-4 w-4" />
                    Previous
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={page + 1 >= pageCount}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    Next
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      <TeamRequestsCard requests={requests} />

      {invitations.length > 0 || invitationsFailed ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Pending invitations</CardTitle>
          </CardHeader>
          <CardContent>
            {invitationsFailed ? (
              <p className="text-sm text-muted-foreground">
                The invitations could not be loaded.
              </p>
            ) : (
              <ul className="divide-y">
                {invitations.map((invitation) => (
                  <li
                    key={invitation.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                  >
                    <div className="min-w-0 text-sm">
                      <span className="break-all">
                        {invitation.invitee?.email || invitation.id}
                      </span>
                      {invitation.expires_at ? (
                        <span className="ml-2 text-xs text-muted-foreground">
                          expires{" "}
                          <DateTime value={invitation.expires_at} dateOnly />
                        </span>
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Revoke the invitation for ${invitation.invitee?.email || invitation.id}`}
                      onClick={() => handleRevoke(invitation)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      ) : null}

      {editing ? (
        <EditRolesDialog
          member={editing}
          assignableRoles={assignableRoles}
          rolesFailed={rolesFailed}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : null}

      <InviteDialog
        open={inviteOpen}
        assignableRoles={assignableRoles}
        onClose={() => setInviteOpen(false)}
        onInvited={() => {
          setInviteOpen(false);
          void load();
        }}
      />

      {confirmDialog}
    </div>
  );
}

function RolePicker({
  roles,
  selected,
  onToggle,
  idPrefix,
  disabled,
}: {
  roles: TeamRoleRecord[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  idPrefix: string;
  disabled?: boolean;
}) {
  return (
    <ul className="max-h-72 space-y-1 overflow-auto">
      {roles.map((role) => (
        <li key={role.id} className="flex items-start gap-2 p-1">
          <Checkbox
            id={`${idPrefix}-${role.id}`}
            checked={selected.has(role.id)}
            onCheckedChange={() => onToggle(role.id)}
            disabled={disabled}
          />
          <label
            htmlFor={`${idPrefix}-${role.id}`}
            className="flex-1 cursor-pointer"
          >
            <div className="text-sm font-medium">{role.name || role.id}</div>
            {role.description ? (
              <div className="text-xs text-muted-foreground">
                {role.description}
              </div>
            ) : null}
          </label>
        </li>
      ))}
    </ul>
  );
}

function useToggleSet(initial: () => Set<string>) {
  const [selected, setSelected] = useState<Set<string>>(initial);
  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  return { selected, setSelected, toggle };
}

function EditRolesDialog({
  member,
  assignableRoles,
  rolesFailed,
  onClose,
  onSaved,
}: {
  member: TeamMemberRecord;
  assignableRoles: TeamRoleRecord[];
  rolesFailed?: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const dataProvider = useDataProvider<AuthHeroDataProvider>();
  const notify = useNotify();
  const { selected, toggle } = useToggleSet(
    () => new Set(member.roles.map((r) => r.id)),
  );
  const [saving, setSaving] = useState(false);

  const before = new Set(member.roles.map((r) => r.id));
  const toAdd = [...selected].filter((id) => !before.has(id));
  const toRemove = [...before].filter((id) => !selected.has(id));
  const changed = toAdd.length + toRemove.length > 0;

  const handleSave = async () => {
    if (!changed) return;
    setSaving(true);
    try {
      const results: TeamChangeResult[] = [];
      if (toAdd.length) {
        results.push(
          await dataProvider.assignTeamMemberRoles(member.user_id, toAdd),
        );
      }
      if (toRemove.length) {
        results.push(
          await dataProvider.removeTeamMemberRoles(member.user_id, toRemove),
        );
      }
      notifyChange(
        notify,
        results,
        "Roles updated",
        "Role change requested. It is done once the control plane has carried it out.",
      );
      onSaved();
    } catch (error) {
      notify(withErrorMessage("Error updating roles", error), {
        type: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => (o || saving ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Roles for {memberLabel(member)}</DialogTitle>
          <DialogDescription>
            Roles decide what this member can change on the tenant.
          </DialogDescription>
        </DialogHeader>
        {rolesFailed ? (
          <p className="text-sm text-destructive">
            The roles could not be loaded. Close this dialog and try again.
          </p>
        ) : assignableRoles.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No roles are available to assign.
          </p>
        ) : (
          <RolePicker
            roles={assignableRoles}
            selected={selected}
            onToggle={toggle}
            idPrefix="role"
            disabled={saving}
          />
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleSave}
            disabled={saving || !changed}
          >
            {saving ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function InviteDialog({
  open,
  assignableRoles,
  onClose,
  onInvited,
}: {
  open: boolean;
  assignableRoles: TeamRoleRecord[];
  onClose: () => void;
  onInvited: () => void;
}) {
  const dataProvider = useDataProvider<AuthHeroDataProvider>();
  const notify = useNotify();
  const { identity } = useGetIdentity();
  const [email, setEmail] = useState("");
  const [touched, setTouched] = useState(false);
  const [sendEmail, setSendEmail] = useState(true);
  const { selected, setSelected, toggle } = useToggleSet(() => new Set());
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  // Synchronous in-flight lock: a rapid second Enter can re-enter before the
  // `busy` state settles, and invitation create is not idempotent.
  const inFlight = useRef(false);

  const emailValid = isValidEmail(email);
  const showEmailError = touched && email.trim() !== "" && !emailValid;

  const reset = () => {
    setEmail("");
    setTouched(false);
    setSendEmail(true);
    setSelected(new Set());
    setServerError(null);
  };

  const close = () => {
    reset();
    onClose();
  };

  const handleInvite = async () => {
    setTouched(true);
    if (inFlight.current || busy || !emailValid) return;
    inFlight.current = true;
    setBusy(true);
    setServerError(null);
    try {
      const result = await dataProvider.createTeamInvitation({
        email: email.trim(),
        inviterName: identity?.fullName,
        sendInvitationEmail: sendEmail,
        ...(selected.size ? { roles: [...selected] } : {}),
      });
      notifyChange(
        notify,
        result,
        `Invitation sent to ${email.trim()}`,
        `Invitation requested for ${email.trim()}. It is sent once the control plane has carried it out.`,
      );
      reset();
      onInvited();
    } catch (error) {
      // Shown in the dialog, next to what the user typed.
      setServerError(withErrorMessage("The invitation was not sent", error));
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o && !busy) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite a team member</DialogTitle>
          <DialogDescription>
            They get an email with a link to join this tenant&apos;s team.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="invite-email">Email</Label>
            <Input
              id="invite-email"
              type="email"
              placeholder="colleague@example.com"
              value={email}
              aria-invalid={showEmailError || undefined}
              aria-describedby={
                showEmailError ? "invite-email-error" : undefined
              }
              onChange={(e) => {
                setEmail(e.target.value);
                setServerError(null);
              }}
              onBlur={() => setTouched(true)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleInvite();
                }
              }}
            />
            {showEmailError ? (
              <p id="invite-email-error" className="text-xs text-destructive">
                Enter a valid email address.
              </p>
            ) : null}
          </div>
          {assignableRoles.length > 0 ? (
            <fieldset className="space-y-1">
              <legend className="text-sm font-medium">Roles</legend>
              <p className="text-xs text-muted-foreground">
                Optional. Roles can also be set after they join.
              </p>
              <RolePicker
                roles={assignableRoles}
                selected={selected}
                onToggle={toggle}
                idPrefix="invite-role"
                disabled={busy}
              />
            </fieldset>
          ) : null}
          <div className="flex items-center gap-2">
            <Switch
              id="invite-send-email"
              checked={sendEmail}
              onCheckedChange={setSendEmail}
            />
            <Label htmlFor="invite-send-email">Send invitation email</Label>
          </div>
          {serverError ? (
            <p role="alert" className="text-sm text-destructive">
              {serverError}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={close}
            disabled={busy}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleInvite}
            disabled={busy || !email.trim()}
          >
            {busy ? (
              <Loader2 className="mr-1 h-4 w-4 animate-spin" />
            ) : (
              <Plus className="mr-1 h-4 w-4" />
            )}
            Send invitation
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
