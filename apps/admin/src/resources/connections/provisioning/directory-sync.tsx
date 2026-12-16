import { useCallback, useEffect, useState } from "react";
import { useDataProvider, useNotify } from "ra-core";
import { RefreshCw, Trash2 } from "lucide-react";
import { Confirm } from "@/components/admin/confirm";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { FramedTable } from "@/components/FramedTable";
import type { AuthHeroDataProvider } from "@/auth0DataProvider";
import { httpStatusOf } from "@/utils/httpStatus";
import { RootAttributesWarning } from "../google-workspace";
import { LoadingState } from "@/components/states/LoadingState";
import { DateTime } from "@/components/DateTime";

type SynchronizeGroups = "all" | "selected" | "off";

interface DirectoryProvisioning {
  mapping: { auth0: string; idp: string }[];
  synchronize_automatically: boolean;
  synchronize_groups: SynchronizeGroups;
  last_synchronization_at?: string;
  last_synchronization_status?: string;
  last_synchronization_error?: string;
}

interface SelectedGroup {
  id: string;
  name?: string;
  email?: string;
}

const GROUP_CHOICES: { id: SynchronizeGroups; name: string }[] = [
  { id: "off", name: "None" },
  { id: "selected", name: "Selected groups" },
  { id: "all", name: "All groups" },
];

const messageOf = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? err.message : fallback;

/**
 * The connection's directory provisioning, through Auth0's
 * `/connections/{id}/directory-provisioning` routes. Saved at once, apart from
 * the connection's own form.
 */
export function DirectorySync({
  connectionId,
  readOnly,
}: {
  connectionId: string;
  readOnly: boolean;
}) {
  const dataProvider = useDataProvider<AuthHeroDataProvider>();
  const notify = useNotify();
  const [config, setConfig] = useState<DirectoryProvisioning | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(async () => {
    try {
      setConfig(
        await dataProvider.directoryProvisioning<DirectoryProvisioning>(
          connectionId,
        ),
      );
      setLoadError(null);
    } catch (err) {
      setConfig(null);
      // 404: not enabled on the connection.
      setLoadError(
        httpStatusOf(err) === 404
          ? null
          : messageOf(err, "Could not load the configuration"),
      );
    } finally {
      setLoading(false);
    }
  }, [dataProvider, connectionId]);

  useEffect(() => {
    load();
  }, [load]);

  const run = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      await action();
      notify(success, { type: "success" });
    } catch (err) {
      notify(messageOf(err, "Something went wrong"), { type: "error" });
    } finally {
      await load();
      setBusy(false);
    }
  };

  const update = (body: Partial<DirectoryProvisioning>) =>
    run(
      () =>
        dataProvider.directoryProvisioning(connectionId, {
          method: "PATCH",
          body,
        }),
      "Directory sync updated",
    );

  if (loading) {
    return <LoadingState />;
  }
  if (loadError) {
    return <p className="text-sm text-destructive">{loadError}</p>;
  }
  if (!config) {
    return (
      <div className="flex flex-col gap-4 items-start">
        <p className="text-sm text-muted-foreground">
          Directory sync brings users, and optionally groups, from the
          customer&apos;s Google Workspace into this connection. Enable the
          Users API on the Details tab and complete the administrator setup
          first.
        </p>
        <Button
          type="button"
          disabled={busy || readOnly}
          onClick={() =>
            run(
              () =>
                dataProvider.directoryProvisioning(connectionId, {
                  method: "POST",
                  body: {},
                }),
              "Directory sync enabled",
            )
          }
        >
          Enable directory sync
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <RootAttributesWarning />
      <section className="flex flex-col gap-2">
        <h3 className="font-medium">Last synchronization</h3>
        <div className="flex items-center gap-2 text-sm">
          {config.last_synchronization_at ? (
            <>
              <Badge
                variant={
                  config.last_synchronization_status === "failed"
                    ? "destructive"
                    : "outline"
                }
              >
                {config.last_synchronization_status}
              </Badge>
              <DateTime value={config.last_synchronization_at} />
            </>
          ) : (
            <span className="text-muted-foreground">Not synchronized yet</span>
          )}
        </div>
        {config.last_synchronization_error && (
          <p className="text-sm text-destructive whitespace-pre-line">
            {config.last_synchronization_error}
          </p>
        )}
        <div>
          <Button
            type="button"
            variant="outline"
            disabled={busy || readOnly}
            onClick={() =>
              run(
                () =>
                  dataProvider.directoryProvisioning(connectionId, {
                    path: "synchronizations",
                    method: "POST",
                  }),
                "Synchronization requested",
              )
            }
          >
            <RefreshCw className="h-4 w-4 mr-1" />
            Synchronize now
          </Button>
        </div>
      </section>

      <div className="flex items-center gap-2">
        <Switch
          id="synchronize-automatically"
          checked={config.synchronize_automatically}
          disabled={busy || readOnly}
          onCheckedChange={(synchronize_automatically) =>
            update({ synchronize_automatically })
          }
        />
        <Label htmlFor="synchronize-automatically">
          Synchronize automatically, 30 minutes after the previous one
        </Label>
      </div>

      <div className="flex flex-col gap-2 max-w-sm">
        <Label htmlFor="synchronize-groups">Groups</Label>
        <Select
          value={config.synchronize_groups}
          disabled={busy || readOnly}
          onValueChange={(value) => {
            const choice = GROUP_CHOICES.find((it) => it.id === value);
            if (choice) update({ synchronize_groups: choice.id });
          }}
        >
          <SelectTrigger id="synchronize-groups">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {GROUP_CHOICES.map((choice) => (
              <SelectItem key={choice.id} value={choice.id}>
                {choice.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-sm text-muted-foreground">
          Groups that are no longer selected are removed here at the next
          synchronization, with the roles they gave. None leaves the groups as
          they are.
        </p>
      </div>

      {config.synchronize_groups === "selected" && (
        <SelectedGroups connectionId={connectionId} readOnly={readOnly} />
      )}

      <p className="text-sm text-muted-foreground">
        {config.mapping.length} attributes are mapped. The mapping is changed
        with the Management API.
      </p>

      <div>
        <Button
          type="button"
          variant="outline"
          disabled={busy || readOnly}
          onClick={() => setConfirming(true)}
        >
          Disable directory sync
        </Button>
        <Confirm
          isOpen={confirming}
          title="Disable directory sync?"
          content="Users and groups stay as they are, and are no longer updated or blocked."
          onClose={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            run(
              () =>
                dataProvider.directoryProvisioning(connectionId, {
                  method: "DELETE",
                }),
              "Directory sync disabled",
            );
          }}
        />
      </div>
    </div>
  );
}

function SelectedGroups({
  connectionId,
  readOnly,
}: {
  connectionId: string;
  readOnly: boolean;
}) {
  const dataProvider = useDataProvider<AuthHeroDataProvider>();
  const notify = useNotify();
  const [groups, setGroups] = useState<SelectedGroup[]>([]);
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const all: SelectedGroup[] = [];
      let from: string | undefined;
      do {
        const page = await dataProvider.directoryProvisioning<{
          groups: SelectedGroup[];
          next?: string;
        }>(connectionId, {
          path: "synchronized-groups",
          query: { take: 100, ...(from ? { from } : {}) },
        });
        all.push(...page.groups);
        from = page.next;
      } while (from);
      setGroups(all);
    } catch (err) {
      notify(messageOf(err, "Could not load the selected groups"), {
        type: "error",
      });
    }
  }, [dataProvider, notify, connectionId]);

  useEffect(() => {
    load();
  }, [load]);

  const change = async (method: "POST" | "DELETE", group: SelectedGroup) => {
    setBusy(true);
    try {
      await dataProvider.directoryProvisioning(connectionId, {
        path: "synchronized-groups",
        method,
        body: { groups: [group] },
      });
      if (method === "POST") {
        setId("");
        setName("");
      }
    } catch (err) {
      notify(messageOf(err, "Could not change the selected groups"), {
        type: "error",
      });
    } finally {
      await load();
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-medium">Selected groups</h3>
      {groups.length > 0 && (
        <FramedTable>
          <TableHeader>
            <TableRow>
              <TableHead>Google group id</TableHead>
              <TableHead>Name</TableHead>
              <TableHead>Email</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.map((group) => (
              <TableRow key={group.id}>
                <TableCell>
                  <code>{group.id}</code>
                </TableCell>
                <TableCell>{group.name}</TableCell>
                <TableCell>{group.email}</TableCell>
                <TableCell className="text-right">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove ${group.name ?? group.id}`}
                    disabled={busy || readOnly}
                    onClick={() => change("DELETE", { id: group.id })}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </FramedTable>
      )}
      <div className="flex gap-2 max-w-xl">
        <Input
          aria-label="Google group id"
          placeholder="Google group id"
          value={id}
          onChange={(event) => setId(event.target.value)}
        />
        <Input
          aria-label="Group name"
          placeholder="Name (optional)"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          disabled={busy || readOnly || !id.trim()}
          onClick={() =>
            change("POST", {
              id: id.trim(),
              ...(name.trim() ? { name: name.trim() } : {}),
            })
          }
        >
          Add
        </Button>
      </div>
    </section>
  );
}
