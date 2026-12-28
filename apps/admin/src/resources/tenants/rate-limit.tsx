import { useId, useState } from "react";
import { useDataProvider, useGetList, useNotify } from "ra-core";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useManagementPermissions } from "@/hooks/useManagementPermissions";
import type { AuthHeroDataProvider } from "@/auth0DataProvider";
import { useDeploymentOptions } from "./deployment";

type TenantRow = {
  id: string;
  deployment_type?: "shared" | "wfp";
  config_sync?: string | null;
  management_api_rate_limit?: string | null;
};

// Not a possible tier name, which starts with a letter or digit.
const NO_LIMIT = "__no_limit";

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

/**
 * Chooses the tenant's Management API rate limit tier. Shown to operators only,
 * and only when the server says which tiers there are (or the tenant has one).
 *
 * The tier is kept on the control plane. A tenant with its own Worker reads it
 * from its own database, so saving also starts the operation that delivers it:
 * a sync for a synced tenant. Any other gets a redeploy, as a sync would leave
 * it with a second copy of the config it inherits.
 */
export function RateLimitCard({
  tenantId,
  disabled,
  onOperation,
}: {
  tenantId: string;
  /** An operation is in flight, so another cannot be started. */
  disabled: boolean;
  /** An operation was started: show it. */
  onOperation: () => Promise<void> | void;
}) {
  const { loading, can } = useManagementPermissions();
  if (loading || !can("update:tenants")) return null;
  return (
    <RateLimitForm
      key={tenantId}
      tenantId={tenantId}
      disabled={disabled}
      onOperation={onOperation}
    />
  );
}

function RateLimitForm({
  tenantId,
  disabled,
  onOperation,
}: Parameters<typeof RateLimitCard>[0]) {
  const dataProvider = useDataProvider<AuthHeroDataProvider>();
  const notify = useNotify();
  const selectId = useId();
  const options = useDeploymentOptions();
  const { data, refetch } = useGetList<TenantRow>("tenants", {
    pagination: { page: 1, perPage: 10 },
    sort: { field: "id", order: "ASC" },
    filter: { q: `id:"${tenantId}"` },
  });
  const tenant = data?.find((row) => row.id === tenantId);
  const [choice, setChoice] = useState<string>();
  const [saving, setSaving] = useState(false);

  if (!options || !tenant) return null;

  const configured = options.management_api_rate_limit_tiers ?? [];
  const current = tenant.management_api_rate_limit || undefined;
  const unknown = current && !configured.includes(current) ? current : null;
  if (configured.length === 0 && !current) return null;

  const saved = current ?? NO_LIMIT;
  const selected = choice ?? saved;
  const ownWorker = tenant.deployment_type === "wfp";
  const synced = tenant.config_sync === "synced";

  const save = async () => {
    setSaving(true);
    try {
      await dataProvider.setTenantRateLimit(
        tenantId,
        selected === NO_LIMIT ? null : selected,
      );
    } catch (error) {
      notify(errorMessage(error, "Could not save the rate limit"), {
        type: "error",
      });
      setSaving(false);
      return;
    }

    try {
      if (ownWorker) {
        const operation = await dataProvider.createTenantOperation(
          tenantId,
          synced ? "sync-defaults" : "upgrade",
        );
        if (operation.status === "failed") {
          throw new Error(operation.error ?? "see the timeline");
        }
      }
      notify("Rate limit saved. It can take a minute to apply.", {
        type: "info",
      });
    } catch (error) {
      notify(
        `Rate limit saved, but not delivered to the tenant: ${errorMessage(error, "unknown error")}. Run "${synced ? "Sync config" : "Redeploy"}" to try again.`,
        { type: "error" },
      );
    } finally {
      await Promise.all([refetch(), onOperation()]);
      setChoice(undefined);
      setSaving(false);
    }
  };

  return (
    <Card data-testid="rate-limit-card">
      <CardHeader>
        <CardTitle>Management API rate limit</CardTitle>
        <CardDescription>
          How fast this tenant&apos;s own clients and users may call the
          Management API. Logging in is not affected.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-2">
            <Label htmlFor={selectId}>Tier</Label>
            <Select
              value={selected}
              onValueChange={setChoice}
              disabled={saving}
            >
              <SelectTrigger id={selectId} className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_LIMIT}>No limit</SelectItem>
                {configured.map((tier) => (
                  <SelectItem key={tier} value={tier}>
                    {tier}
                  </SelectItem>
                ))}
                {unknown && (
                  <SelectItem value={unknown}>
                    {unknown} (not configured)
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
          </div>
          <Button
            type="button"
            onClick={save}
            disabled={saving || selected === saved || (ownWorker && disabled)}
          >
            {saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
            Save
          </Button>
        </div>
        {ownWorker && (
          <p className="mt-2 text-sm text-muted-foreground">
            {synced
              ? "Saving also syncs the tenant's config, which delivers the tier to it."
              : "Saving also redeploys the tenant, which delivers the tier to it."}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
