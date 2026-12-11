import { useState } from "react";
import { useDataProvider, useNotify } from "ra-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Power, TriangleAlert } from "lucide-react";
import type {
  AuthHeroDataProvider,
  ScimConfigurationRecord,
  ScimTokenRecord,
} from "@/auth0DataProvider";
import { useTenantId } from "@/TenantContext";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { DialogDescription } from "@/components/ui/dialog";
import { Confirm } from "@/components/admin/confirm";
import { useScimEndpoints, type ScimEndpoint } from "./scim-endpoint";
import { ScimSettingsCard } from "./scim-settings-card";
import { ScimTokensCard, scimTokensQueryKey } from "./scim-tokens-card";
import {
  CopyButton,
  ScimFailureNotice,
  formatDateTime,
  writeErrorMessage,
} from "./scim-ui";

const ENDPOINT_LABELS: Record<ScimEndpoint["source"], string> = {
  custom_domain: "Custom domain",
  tenant_host: "Tenant host",
  shared_host: "API host",
};

function ScimEndpointCard({ connectionId }: { connectionId: string }) {
  const { endpoints, tenantUnresolvable, isPending } =
    useScimEndpoints(connectionId);

  return (
    <Card>
      <CardHeader>
        <CardTitle>SCIM endpoint</CardTitle>
        <CardDescription>
          Paste this base URL into the identity provider: the Tenant URL in
          Microsoft Entra ID, or the SCIM connector base URL in Okta. It serves{" "}
          <code>/Users</code> and <code>/Groups</code> for this connection only.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {isPending && endpoints.length === 0 && (
          <p className="text-sm text-muted-foreground">Resolving URL…</p>
        )}
        {endpoints.map((endpoint, index) => (
          <div key={endpoint.url} className="flex flex-col gap-1">
            <div className="flex items-center gap-2 text-sm font-medium">
              {ENDPOINT_LABELS[endpoint.source]}
              {index === 0 && endpoints.length > 1 && (
                <Badge variant="secondary">Recommended</Badge>
              )}
            </div>
            <div className="flex items-center gap-2">
              <code
                className="flex-1 break-all rounded-md border bg-muted px-3 py-2 text-sm"
                data-testid="scim-endpoint-url"
              >
                {endpoint.url}
              </code>
              <CopyButton value={endpoint.url} what="SCIM endpoint URL" />
            </div>
          </div>
        ))}
        {tenantUnresolvable && (
          <Alert>
            <TriangleAlert className="h-4 w-4" />
            <AlertDescription>
              No SCIM URL is available for this tenant. The admin reaches it
              through a host shared by several tenants and names the tenant in a{" "}
              <code>tenant-id</code> header, which an identity provider cannot
              send. Add a custom domain for the tenant, or use the tenant&apos;s
              subdomain of the auth server.
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}

function TurnOffDialog({
  open,
  loading,
  connectionName,
  tokenCount,
  onConfirm,
  onClose,
}: {
  open: boolean;
  loading: boolean;
  connectionName: string;
  tokenCount: number | undefined;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const tokens =
    tokenCount === undefined
      ? "all its tokens"
      : tokenCount === 1
        ? "its 1 token"
        : `all ${tokenCount} of its tokens`;
  return (
    <Confirm
      isOpen={open}
      loading={loading}
      title="Turn off SCIM provisioning?"
      content={
        <DialogDescription asChild>
          <div className="flex flex-col gap-2 text-sm">
            <p>
              This deletes the SCIM settings of{" "}
              <strong>{connectionName}</strong> and {tokens}. The identity
              provider&apos;s requests are rejected from then on.
            </p>
            <p>
              <strong>What stops:</strong> creating, updating, deactivating and
              deleting users, and syncing groups and their members. People
              removed or deactivated in the identity provider keep their access
              here until you block or delete them yourself.
            </p>
            <p>
              <strong>What stays:</strong> users and groups that were already
              provisioned, with their roles. They are not deleted or blocked,
              and users can still sign in through the connection.
            </p>
            <p>
              Turning SCIM on again starts from the default settings and needs a
              new token.
            </p>
          </div>
        </DialogDescription>
      }
      confirm="Turn off SCIM"
      confirmColor="warning"
      onConfirm={onConfirm}
      onClose={onClose}
    />
  );
}

/**
 * SCIM 2.0 inbound provisioning for one connection: whether it is on, the
 * endpoint to give the identity provider, its tokens and its settings. Talks
 * to `/api/v2/connections/{id}/scim-configuration` directly; none of it is
 * part of the connection record or its form.
 */
export function ScimProvisioning({
  connectionId,
  connectionName,
  strategy,
  connectionOptions,
  readOnly,
}: {
  connectionId: string;
  connectionName: string;
  strategy: string | undefined;
  connectionOptions: Record<string, unknown> | undefined;
  readOnly: boolean;
}) {
  const tenantId = useTenantId();
  const dataProvider = useDataProvider<AuthHeroDataProvider>();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const configKey = ["scim", tenantId, connectionId, "config"];

  // The defaults route only exists where SCIM does, so it tells "this server
  // has no SCIM" (404/501) apart from "SCIM is off here" (404 on the config).
  const defaults = useQuery({
    queryKey: ["scim", tenantId, connectionId, "defaults"],
    queryFn: () => dataProvider.getScimDefaultMapping(connectionId),
    retry: false,
  });
  const configuration = useQuery({
    queryKey: configKey,
    queryFn: () => dataProvider.getScimConfiguration(connectionId),
    enabled: defaults.isSuccess,
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);

  const setConfiguration = (value: ScimConfigurationRecord | null) =>
    queryClient.setQueryData(configKey, value);

  const turnOn = async () => {
    setBusy(true);
    try {
      // No body: the server picks the defaults for this connection's strategy.
      const created = await dataProvider.createScimConfiguration(connectionId);
      setConfiguration(created);
      notify("SCIM provisioning turned on. Create a token next.", {
        type: "success",
      });
    } catch (error) {
      notify(writeErrorMessage(error, "create:scim_config"), {
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    setBusy(true);
    try {
      await dataProvider.deleteScimConfiguration(connectionId);
      setConfirmOff(false);
      setConfiguration(null);
      queryClient.removeQueries({
        queryKey: scimTokensQueryKey(tenantId, connectionId),
      });
      notify("SCIM provisioning turned off", { type: "success" });
    } catch (error) {
      notify(writeErrorMessage(error, "delete:scim_config"), {
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  if (defaults.isPending || (defaults.isSuccess && configuration.isPending)) {
    return <p className="text-sm text-muted-foreground">Loading SCIM…</p>;
  }
  if (defaults.isError) {
    return (
      <ScimFailureNotice
        error={defaults.error}
        scope="read:scim_config"
        what="SCIM settings"
        onRetry={() => void defaults.refetch()}
      />
    );
  }
  if (configuration.isError) {
    return (
      <ScimFailureNotice
        error={configuration.error}
        scope="read:scim_config"
        what="SCIM settings"
        onRetry={() => void configuration.refetch()}
      />
    );
  }

  const config = configuration.data;
  if (!config) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            SCIM provisioning <Badge variant="outline">Off</Badge>
          </CardTitle>
          <CardDescription>
            Let the identity provider (Microsoft Entra ID, Okta, OneLogin, …)
            create, update and remove this connection&apos;s users and groups
            over SCIM 2.0, so people it removes lose access here too.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            Turning it on uses the server&apos;s default settings for this
            connection
            {defaults.data && (
              <>
                {" "}
                (users identified by{" "}
                <code>{defaults.data.user_id_attribute}</code>)
              </>
            )}
            . You can change them afterwards, then create a token for the
            identity provider.
          </p>
          {readOnly ? (
            <p className="text-sm text-muted-foreground">
              SCIM is off for this connection.
            </p>
          ) : (
            <div>
              <Button
                type="button"
                onClick={() => void turnOn()}
                disabled={busy}
              >
                <Power className="h-4 w-4" />
                {busy ? "Turning on…" : "Turn on SCIM"}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  const tokenCount = queryClient.getQueryData<ScimTokenRecord[]>(
    scimTokensQueryKey(tenantId, connectionId),
  )?.length;

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <CardTitle className="flex items-center gap-2">
              SCIM provisioning <Badge>On</Badge>
            </CardTitle>
            <CardDescription>
              On since {formatDateTime(config.created_at)}. The identity
              provider manages this connection&apos;s users and groups.
            </CardDescription>
          </div>
          {!readOnly && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setConfirmOff(true)}
              disabled={busy}
            >
              <Power className="h-4 w-4" />
              Turn off
            </Button>
          )}
        </CardHeader>
      </Card>
      <ScimEndpointCard connectionId={connectionId} />
      <ScimTokensCard
        tenantId={tenantId}
        connectionId={connectionId}
        readOnly={readOnly}
      />
      <ScimSettingsCard
        key={config.updated_at}
        connectionId={connectionId}
        strategy={strategy}
        connectionOptions={connectionOptions}
        configuration={config}
        defaults={defaults.data}
        readOnly={readOnly}
        onSaved={setConfiguration}
      />
      <TurnOffDialog
        open={confirmOff}
        loading={busy}
        connectionName={connectionName}
        tokenCount={tokenCount}
        onConfirm={() => void turnOff()}
        onClose={() => setConfirmOff(false)}
      />
    </div>
  );
}
