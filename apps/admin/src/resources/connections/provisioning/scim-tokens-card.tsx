import { useState } from "react";
import { useDataProvider, useNotify } from "ra-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Plus, TriangleAlert } from "lucide-react";
import type {
  AuthHeroDataProvider,
  ScimTokenRecord,
} from "@/auth0DataProvider";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Confirm } from "@/components/admin/confirm";
import {
  SCIM_RESOURCES,
  SCIM_VERBS,
  TOKEN_LIFETIMES,
  describeScopes,
  isTokenExpired,
  scimScope,
  validUntilFor,
  type TokenLifetime,
} from "./scim-support";
import {
  CopyButton,
  ScimFailureNotice,
  formatDateTime,
  preventFormSubmit,
  writeErrorMessage,
} from "./scim-ui";

export function scimTokensQueryKey(
  tenantId: string | undefined,
  connectionId: string,
) {
  return ["scim", tenantId, connectionId, "tokens"];
}

function TokenSecret({ secret }: { secret: string }) {
  return (
    <div className="flex flex-col gap-3">
      <Alert variant="destructive">
        <TriangleAlert className="h-4 w-4" />
        <AlertTitle>Copy the token now</AlertTitle>
        <AlertDescription>
          It is shown only this once and cannot be retrieved later. Paste it
          into the identity provider as the SCIM bearer token (called Secret
          Token in Microsoft Entra ID). If it is lost, create a new token and
          revoke this one.
        </AlertDescription>
      </Alert>
      <div className="flex gap-2">
        <Input
          readOnly
          aria-label="SCIM token"
          value={secret}
          className="font-mono"
          autoComplete="off"
          spellCheck={false}
          onFocus={(event) => event.target.select()}
        />
        <CopyButton value={secret} what="Token" />
      </div>
    </div>
  );
}

function CreateTokenDialog({
  connectionId,
  open,
  onClose,
  onCreated,
}: {
  connectionId: string;
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const dataProvider = useDataProvider<AuthHeroDataProvider>();
  const notify = useNotify();
  const [lifetime, setLifetime] = useState<TokenLifetime>("365");
  const [customDate, setCustomDate] = useState("");
  const [allScopes, setAllScopes] = useState(true);
  const [scopes, setScopes] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  // The secret lives only in this dialog's state: never in the query cache,
  // the form, the URL or a notification. Closing the dialog drops it.
  const [secret, setSecret] = useState<string | null>(null);

  const validUntil = validUntilFor(lifetime, customDate);
  const scopesMissing = !allScopes && scopes.length === 0;

  // Reset once the exit animation has finished (onCloseAutoFocus), so the
  // dialog doesn't flip back to the create form while it fades out. The
  // content, secret included, is unmounted at the same moment. The parent
  // also mounts a fresh dialog for every opening, so a secret can't carry
  // over to a later one.
  const reset = () => {
    setSecret(null);
    setLifetime("365");
    setCustomDate("");
    setAllScopes(true);
    setScopes([]);
  };
  // While the token is being created the dialog can't be dismissed (Cancel,
  // the close button, Escape, a click outside): the response carries the
  // only copy of the secret, and it has to land in an open dialog.
  const close = () => {
    if (!creating) onClose();
  };
  const blockWhileCreating = (event: Event) => {
    if (creating) event.preventDefault();
  };

  const toggleScope = (scope: string, checked: boolean) =>
    setScopes((current) =>
      checked
        ? [...current, scope]
        : current.filter((value) => value !== scope),
    );

  const create = async () => {
    if (validUntil === null || scopesMissing) return;
    setCreating(true);
    try {
      const created = await dataProvider.createScimToken(connectionId, {
        scopes: allScopes ? [] : scopes,
        ...(validUntil ? { valid_until: validUntil } : {}),
      });
      setSecret(created.token);
      onCreated();
    } catch (error) {
      notify(writeErrorMessage(error, "create:scim_token"), { type: "error" });
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent
        className="sm:max-w-lg"
        onCloseAutoFocus={reset}
        onEscapeKeyDown={blockWhileCreating}
        onInteractOutside={blockWhileCreating}
      >
        <DialogHeader>
          <DialogTitle>
            {secret ? "SCIM token created" : "Create SCIM token"}
          </DialogTitle>
          <DialogDescription>
            {secret
              ? "The identity provider authenticates its SCIM requests with this token."
              : "A bearer token the identity provider uses to call this connection's SCIM endpoint. It works for this connection only."}
          </DialogDescription>
        </DialogHeader>

        {secret ? (
          <TokenSecret secret={secret} />
        ) : (
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-2">
              <Label htmlFor="scim-token-lifetime">Expires</Label>
              <select
                id="scim-token-lifetime"
                className="border-input bg-background h-9 rounded-md border px-3 text-sm"
                value={lifetime}
                onChange={(event) => {
                  const next = TOKEN_LIFETIMES.find(
                    (option) => option.id === event.target.value,
                  );
                  if (next) setLifetime(next.id);
                }}
              >
                {TOKEN_LIFETIMES.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
              {lifetime === "custom" && (
                <Input
                  type="date"
                  aria-label="Expiry date"
                  value={customDate}
                  onChange={(event) => setCustomDate(event.target.value)}
                  onKeyDown={preventFormSubmit}
                />
              )}
              {validUntil === null && (
                <p className="text-sm text-destructive">
                  Pick a date in the future.
                </p>
              )}
              {lifetime === "never" && (
                <p className="text-sm text-muted-foreground">
                  The token works until it is revoked.
                </p>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <Label>Allowed operations</Label>
              <RadioGroup
                value={allScopes ? "all" : "some"}
                onValueChange={(value) => setAllScopes(value === "all")}
              >
                <div className="flex items-center gap-2">
                  <RadioGroupItem value="all" id="scim-scopes-all" />
                  <Label htmlFor="scim-scopes-all" className="font-normal">
                    All SCIM operations on users and groups
                  </Label>
                </div>
                <div className="flex items-center gap-2">
                  <RadioGroupItem value="some" id="scim-scopes-some" />
                  <Label htmlFor="scim-scopes-some" className="font-normal">
                    Only these
                  </Label>
                </div>
              </RadioGroup>
              {!allScopes && (
                <div className="grid grid-cols-[auto_repeat(5,minmax(0,1fr))] items-center gap-x-3 gap-y-2 text-sm">
                  <span />
                  {SCIM_VERBS.map((verb) => (
                    <span key={verb.id} className="text-muted-foreground">
                      {verb.label}
                    </span>
                  ))}
                  {SCIM_RESOURCES.map((resource) => (
                    <div key={resource.id} className="contents">
                      <span className="font-medium">{resource.label}</span>
                      {SCIM_VERBS.map((verb) => {
                        const scope = scimScope(verb.id, resource.id);
                        return (
                          <Checkbox
                            key={scope}
                            aria-label={scope}
                            checked={scopes.includes(scope)}
                            onCheckedChange={(checked) =>
                              toggleScope(scope, checked === true)
                            }
                          />
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
              {scopesMissing && (
                <p className="text-sm text-destructive">
                  Select at least one operation.
                </p>
              )}
            </div>
          </div>
        )}

        <DialogFooter>
          {secret ? (
            <Button type="button" onClick={close}>
              I have copied the token
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                onClick={close}
                disabled={creating}
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={create}
                disabled={creating || validUntil === null || scopesMissing}
              >
                {creating ? "Creating…" : "Create token"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ScimTokensCard({
  tenantId,
  connectionId,
  readOnly,
}: {
  tenantId: string | undefined;
  connectionId: string;
  readOnly: boolean;
}) {
  const dataProvider = useDataProvider<AuthHeroDataProvider>();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const queryKey = scimTokensQueryKey(tenantId, connectionId);
  const tokens = useQuery({
    queryKey,
    queryFn: () => dataProvider.listScimTokens(connectionId),
    retry: false,
  });
  const [creating, setCreating] = useState(false);
  // A new key for every opening mounts a fresh dialog with empty state.
  const [dialogKey, setDialogKey] = useState(0);
  const [revoking, setRevoking] = useState<ScimTokenRecord | null>(null);
  const [revokePending, setRevokePending] = useState(false);

  const refresh = () => queryClient.invalidateQueries({ queryKey });

  const revoke = async () => {
    if (!revoking) return;
    setRevokePending(true);
    try {
      await dataProvider.deleteScimToken(connectionId, revoking.token_id);
      notify("SCIM token revoked", { type: "success" });
      setRevoking(null);
      await refresh();
    } catch (error) {
      notify(writeErrorMessage(error, "delete:scim_token"), { type: "error" });
    } finally {
      setRevokePending(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <CardTitle>Tokens</CardTitle>
          <CardDescription>
            Bearer tokens for the identity provider. The secret is shown once,
            when the token is created.
          </CardDescription>
        </div>
        {!readOnly && (
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setDialogKey((key) => key + 1);
              setCreating(true);
            }}
            disabled={tokens.isError}
          >
            <Plus className="h-4 w-4" />
            Create token
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {tokens.isPending ? (
          <p className="text-sm text-muted-foreground">Loading tokens…</p>
        ) : tokens.isError ? (
          <ScimFailureNotice
            error={tokens.error}
            scope="read:scim_token"
            what="SCIM tokens"
            onRetry={() => void tokens.refetch()}
          />
        ) : tokens.data.length === 0 ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <KeyRound className="h-4 w-4" />
            No tokens yet. The identity provider needs one to connect.
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Token ID</TableHead>
                <TableHead>Operations</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Last used</TableHead>
                <TableHead>Expires</TableHead>
                {!readOnly && <TableHead />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {tokens.data.map((token) => {
                const expired = isTokenExpired(token);
                return (
                  <TableRow key={token.token_id}>
                    <TableCell className="font-mono text-xs">
                      {token.token_id}
                    </TableCell>
                    <TableCell className="max-w-56 whitespace-normal text-xs">
                      {describeScopes(token.scopes)}
                    </TableCell>
                    <TableCell>{formatDateTime(token.created_at)}</TableCell>
                    <TableCell>
                      {token.last_used_at
                        ? formatDateTime(token.last_used_at)
                        : "Never"}
                    </TableCell>
                    <TableCell>
                      {token.valid_until ? (
                        <span className="flex items-center gap-2">
                          {formatDateTime(token.valid_until)}
                          {expired && (
                            <Badge variant="destructive">Expired</Badge>
                          )}
                        </span>
                      ) : (
                        "Never"
                      )}
                    </TableCell>
                    {!readOnly && (
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setRevoking(token)}
                        >
                          Revoke
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <CreateTokenDialog
        key={dialogKey}
        connectionId={connectionId}
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={() => void refresh()}
      />
      <Confirm
        isOpen={revoking !== null}
        loading={revokePending}
        title="Revoke SCIM token?"
        content={
          <DialogDescription>
            Requests the identity provider sends with token{" "}
            <code>{revoking?.token_id}</code> are rejected from now on, so
            provisioning stops until it is given another token. This cannot be
            undone.
          </DialogDescription>
        }
        confirm="Revoke token"
        confirmColor="warning"
        onConfirm={() => void revoke()}
        onClose={() => setRevoking(null)}
      />
    </Card>
  );
}
