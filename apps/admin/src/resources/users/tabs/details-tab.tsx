import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import {
  useDataProvider,
  useNotify,
  useRecordContext,
  useRefresh,
} from "ra-core";
import { Link2, Link2Off, Pencil, Search } from "lucide-react";
import { MetadataInput } from "@/components/MetadataInput";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { TextInput } from "@/components/admin";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";
import { Strategy } from "@/utils/Strategy";
import type { UserIdentity, UserRecord } from "./types";
import { withErrorMessage } from "@/utils/errorMessage";
import { DateTime } from "@/components/DateTime";
import { StatusBadge } from "@/components/StatusBadge";
import { ConfirmIconButton } from "@/components/ConfirmIconButton";

interface EditFieldDialogProps {
  open: boolean;
  onClose: () => void;
  field: "email" | "username" | "phone_number";
  label: string;
  verifiedField?: "email_verified" | "phone_verified";
}

function EditFieldDialog({
  open,
  onClose,
  field,
  label,
  verifiedField,
}: EditFieldDialogProps) {
  const record = useRecordContext<UserRecord>();
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const refresh = useRefresh();
  const [value, setValue] = useState("");
  const [verified, setVerified] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && record) {
      setValue(record[field] ?? "");
      if (verifiedField) {
        setVerified(!!record[verifiedField]);
      }
    }
  }, [open, record, field, verifiedField]);

  const handleSave = async () => {
    if (!record) return;
    setSaving(true);
    try {
      const data: Record<string, unknown> = { [field]: value };
      if (verifiedField) data[verifiedField] = verified;
      await dataProvider.update("users", {
        id: record.id,
        data,
        previousData: record,
      });
      notify(`${label} updated`, { type: "success" });
      refresh();
      onClose();
    } catch {
      notify(`Error updating ${label.toLowerCase()}`, { type: "error" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit {label}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor={`edit-${field}`}>{label}</Label>
            <Input
              id={`edit-${field}`}
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !saving) {
                  e.preventDefault();
                  handleSave();
                }
              }}
            />
          </div>
          {verifiedField && (
            <div className="flex items-center gap-2">
              <Switch
                id={`edit-${field}-verified`}
                checked={verified}
                onCheckedChange={setVerified}
              />
              <Label htmlFor={`edit-${field}-verified`}>Verified</Label>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function IdentityRow({
  label,
  value,
  verified,
  onEdit,
}: {
  label: string;
  value?: ReactNode;
  verified?: boolean | null;
  onEdit?: () => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="text-sm font-medium text-muted-foreground">{label}</div>
      <div className="flex items-center gap-2">
        <span className="text-sm">{value || "—"}</span>
        {value && verified !== null && verified !== undefined && (
          <StatusBadge tone={verified ? "success" : "warning"}>
            {verified ? "Verified" : "Unverified"}
          </StatusBadge>
        )}
        {onEdit && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            aria-label={`Edit ${label}`}
            onClick={onEdit}
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}

function IdentityCard() {
  const record = useRecordContext<UserRecord>();
  const [editing, setEditing] = useState<{
    field: "email" | "username" | "phone_number";
    label: string;
    verifiedField?: "email_verified" | "phone_verified";
  } | null>(null);

  if (!record) return null;
  const linkedCount = Math.max((record.identities?.length ?? 1) - 1, 0);

  return (
    <>
      <FormSection title="Identity">
        <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
          <IdentityRow
            label="Email"
            value={record.email}
            verified={record.email ? !!record.email_verified : null}
            onEdit={() =>
              setEditing({
                field: "email",
                label: "Email",
                verifiedField: "email_verified",
              })
            }
          />
          <IdentityRow
            label="Username"
            value={record.username}
            onEdit={() => setEditing({ field: "username", label: "Username" })}
          />
          <IdentityRow
            label="Phone number"
            value={record.phone_number}
            verified={record.phone_number ? !!record.phone_verified : null}
            onEdit={() =>
              setEditing({
                field: "phone_number",
                label: "Phone number",
                verifiedField: "phone_verified",
              })
            }
          />
          <IdentityRow
            label="Primary identity provider"
            value={record.connection}
          />
          <IdentityRow
            label="Latest login"
            value={<DateTime value={record.last_login} empty="Never" />}
          />
          <IdentityRow
            label="Linked accounts"
            value={
              linkedCount === 0
                ? "None"
                : `${linkedCount} account${linkedCount !== 1 ? "s" : ""}`
            }
          />
        </div>
      </FormSection>
      {editing && (
        <EditFieldDialog
          open
          onClose={() => setEditing(null)}
          field={editing.field}
          label={editing.label}
          verifiedField={editing.verifiedField}
        />
      )}
    </>
  );
}

function UnlinkIdentityButton({ identity }: { identity: UserIdentity }) {
  const record = useRecordContext<UserRecord>();
  const dataProvider = useDataProvider();
  if (!record || identity.provider === "auth0") return null;
  return (
    <ConfirmIconButton
      label="Unlink identity"
      icon={<Link2Off className="h-4 w-4" />}
      title="Unlink identity?"
      content={`Unlink ${identity.provider}/${identity.user_id} from this user? This cannot be undone.`}
      confirmLabel="Unlink"
      success="Identity unlinked"
      errorPrefix="Error unlinking identity"
      onConfirm={() =>
        dataProvider.delete(
          `users/${record.id}/identities/${identity.provider}`,
          { id: identity.user_id },
        )
      }
    />
  );
}

function IdentitiesTable() {
  const record = useRecordContext<UserRecord>();
  const identities = record?.identities ?? [];
  if (identities.length === 0) return null;

  return (
    <FramedTable>
      <TableHeader>
        <TableRow>
          <TableHead>Connection</TableHead>
          <TableHead>Provider</TableHead>
          <TableHead>User ID</TableHead>
          <TableHead>Social</TableHead>
          <TableHead className="w-12" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {identities.map((identity) => (
          <TableRow key={`${identity.provider}-${identity.user_id}`}>
            <TableCell>{identity.connection}</TableCell>
            <TableCell>{identity.provider}</TableCell>
            <TableCell className="font-mono text-xs">
              {identity.user_id}
              {identities.length > 1 &&
                record?.user_id ===
                  `${identity.provider}|${identity.user_id}` && (
                  <Badge variant="secondary" className="ml-2">
                    Primary
                  </Badge>
                )}
            </TableCell>
            <TableCell>{identity.isSocial ? "Yes" : "No"}</TableCell>
            <TableCell>
              <UnlinkIdentityButton identity={identity} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </FramedTable>
  );
}

// Only a complete address gets the field-scoped exact lookup; partial input
// ("harald", "@gmail.com") still needs the substring search.
function isEmailAddress(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function LinkUserButton() {
  const record = useRecordContext<UserRecord>();
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<UserRecord[]>([]);

  const reset = () => {
    setSearchText("");
    setResults([]);
  };
  const handleClose = () => {
    setOpen(false);
    reset();
  };

  const search = async () => {
    const term = searchText.trim();
    if (!term || !record) return;
    setSearching(true);
    try {
      const { data } = await dataProvider.getList<UserRecord>("users", {
        pagination: { page: 1, perPage: 10 },
        sort: { field: "email", order: "ASC" },
        // A full email address goes out as a field-scoped `email:"..."`
        // clause, which the API resolves with an indexed lookup. A bare `q`
        // term becomes a substring search across several columns and scans
        // the tenant's whole users table, so keep it only for the partial
        // searches that actually need it.
        filter: isEmailAddress(term) ? { email: term } : { q: term },
      });
      setResults(data.filter((u) => u.id !== record.id));
    } catch (error) {
      notify(withErrorMessage("Error searching for users", error), {
        type: "error",
      });
    } finally {
      setSearching(false);
    }
  };

  const link = async (userId: string | number) => {
    if (!record) return;
    try {
      await dataProvider.create(`users/${userId}/identities`, {
        data: { link_with: record.id },
      });
      notify("User linked", { type: "success" });
      handleClose();
      refresh();
    } catch (error) {
      notify(withErrorMessage("Error linking users", error), { type: "error" });
    }
  };

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        <Link2 className="h-4 w-4 mr-2" />
        Link user
      </Button>
      <Dialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(true) : handleClose())}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Link user</DialogTitle>
            <DialogDescription>
              Search for the user that should become the primary. The current
              user becomes a linked identity of the picked user, and its profile
              is no longer listed on its own.
            </DialogDescription>
          </DialogHeader>
          <div className="flex gap-2">
            <Input
              aria-label="Search by email"
              placeholder="Search by email"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  search();
                }
              }}
            />
            <Button
              variant="outline"
              onClick={search}
              disabled={searching || !searchText.trim()}
            >
              <Search className="h-4 w-4 mr-1" />
              Search
            </Button>
          </div>
          <div className="max-h-72 overflow-auto">
            {searching ? (
              <p className="text-sm text-muted-foreground py-4 text-center">
                Searching…
              </p>
            ) : results.length > 0 ? (
              <ul className="divide-y">
                {results.map((u) => (
                  <li key={u.id}>
                    <button
                      type="button"
                      className="w-full text-left py-2 px-1 hover:bg-muted rounded"
                      onClick={() => link(u.id)}
                    >
                      <div className="text-sm font-medium">
                        {u.email || u.phone_number || u.id}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        ID: {u.id} · Connection: {u.connection}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            ) : searchText ? (
              <p className="text-sm text-muted-foreground py-4 text-center">
                No users found
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={handleClose}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function PasswordChangeSection() {
  const record = useRecordContext<UserRecord>();
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);

  const hasPasswordIdentity = useMemo(() => {
    if (!record) return false;
    if (record.connection === Strategy.USERNAME_PASSWORD) return true;
    return (record.identities ?? []).some(
      (i) => i.connection === Strategy.USERNAME_PASSWORD,
    );
  }, [record]);

  if (!hasPasswordIdentity || !record) return null;

  const handleClose = () => {
    setOpen(false);
    setNewPassword("");
    setConfirmPassword("");
  };

  const handleSave = async () => {
    if (!newPassword) {
      notify("Please enter a new password", { type: "warning" });
      return;
    }
    if (newPassword !== confirmPassword) {
      notify("Passwords do not match", { type: "warning" });
      return;
    }
    if (newPassword.length < 8) {
      notify("Password must be at least 8 characters", { type: "warning" });
      return;
    }
    setSaving(true);
    try {
      await dataProvider.update("users", {
        id: record.id,
        data: {
          password: newPassword,
          connection: Strategy.USERNAME_PASSWORD,
        },
        previousData: record,
      });
      notify("Password updated", { type: "success" });
      handleClose();
      refresh();
    } catch (error) {
      notify(withErrorMessage("Error updating password", error), {
        type: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormSection title="Password">
      <p className="text-sm text-muted-foreground">
        This user has a password connection. You can update their password here.
      </p>
      <div>
        <Button type="button" variant="outline" onClick={() => setOpen(true)}>
          Change password
        </Button>
      </div>

      <Dialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(true) : handleClose())}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change password</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor="new-password">New password</Label>
              <Input
                id="new-password"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="confirm-password">Confirm password</Label>
              <Input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !saving &&
                    newPassword &&
                    newPassword === confirmPassword
                  ) {
                    e.preventDefault();
                    handleSave();
                  }
                }}
              />
              {confirmPassword && newPassword !== confirmPassword && (
                <p className="text-xs text-destructive">
                  Passwords do not match
                </p>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={handleClose} disabled={saving}>
              Cancel
            </Button>
            <Button
              onClick={handleSave}
              disabled={
                saving || !newPassword || newPassword !== confirmPassword
              }
            >
              {saving ? "Saving…" : "Save password"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </FormSection>
  );
}

export function DetailsTab() {
  return (
    <FormSections>
      <IdentityCard />

      <FormSection title="User profile">
        <FieldPair>
          <TextInput source="name" />
          <TextInput source="nickname" />
        </FieldPair>
        <FieldPair>
          <TextInput source="given_name" />
          <TextInput source="family_name" />
        </FieldPair>
        <FieldPair>
          <TextInput source="birthdate" type="date" label="Birthdate" />
          <TextInput
            source="picture"
            placeholder="https://example.com/avatar.png"
          />
        </FieldPair>
      </FormSection>

      <FormSection title="Address">
        <FieldPair>
          <TextInput source="address.street_address" label="Street address" />
          <TextInput source="address.locality" label="City / locality" />
        </FieldPair>
        <FieldPair>
          <TextInput source="address.postal_code" label="Postal code" />
          <TextInput source="address.region" label="State / region" />
        </FieldPair>
        <FieldPair>
          <TextInput source="address.country" label="Country" />
          <TextInput source="address.formatted" label="Formatted address" />
        </FieldPair>
      </FormSection>

      <FormSection title="Identities">
        <IdentitiesTable />
        <div>
          <LinkUserButton />
        </div>
      </FormSection>

      <FormSection title="Metadata">
        <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-2">
          <MetadataInput
            source="user_metadata"
            label="User metadata"
            helperText="Data the user can read and edit, such as preferences."
          />
          <MetadataInput
            source="app_metadata"
            label="App metadata"
            helperText="Data the user can't edit, such as roles or plan."
          />
        </div>
      </FormSection>

      <PasswordChangeSection />
    </FormSections>
  );
}
