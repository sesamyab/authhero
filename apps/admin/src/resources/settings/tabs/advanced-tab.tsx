import { useState } from "react";
import { Trash } from "lucide-react";
import { useDelete, useNotify, useRecordContext } from "ra-core";
import {
  TextArrayInput,
  BooleanInput,
  SelectInput,
  TextInput,
} from "@/components/admin";
import { Button } from "@/components/ui/button";
import { Confirm } from "@/components/admin/confirm";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";
import { SyncStatusCard } from "@/components/inheritance/SyncStatusCard";
import { useTenantId } from "@/TenantContext";
import { getBasePath } from "@/utils/runtimeConfig";
import { DESTRUCTIVE_OUTLINE } from "@/components/ConfirmDeleteButton";
import { cn } from "@/lib/utils";

interface TenantSettingsRecord {
  id?: string;
  is_control_plane?: boolean;
}

const CONFIG_SYNC_CHOICES = [
  { id: "inherit-on-read", name: "Inherit on read" },
  { id: "synced", name: "Synced" },
];

/**
 * How the tenant gets config inherited from the control plane. The control
 * plane itself has nothing to inherit, so it does not show the field. The
 * server only lets a control-plane credential change it.
 */
function ConfigSyncInput() {
  const record = useRecordContext<TenantSettingsRecord>();
  if (record?.is_control_plane) return null;

  return (
    <SelectInput
      source="config_sync"
      label="Config sync"
      choices={CONFIG_SYNC_CHOICES}
      defaultValue="inherit-on-read"
      helperText="Inherit on read: connections, hooks, email provider and system API scopes are merged in from the control plane at request time. Synced: only this tenant's own database is read; sync the control plane's config into it first."
    />
  );
}

/**
 * The tenant config is inherited from. Empty means the control plane. The
 * server validates it (no cycles, depth limit) and answers 400 otherwise.
 */
function ParentTenantInput() {
  const record = useRecordContext<TenantSettingsRecord>();
  if (record?.is_control_plane) return null;

  return (
    <TextInput
      source="parent_tenant_id"
      label="Parent tenant"
      helperText="The tenant this one inherits config from. Leave empty to inherit from the control plane."
    />
  );
}

function DeleteTenantSection() {
  const tenantId = useTenantId();
  const record = useRecordContext<TenantSettingsRecord>();
  const [open, setOpen] = useState(false);
  const [deleteOne, { isPending }] = useDelete();
  const notify = useNotify();

  if (!tenantId || record?.is_control_plane) return null;

  const handleConfirm = () => {
    deleteOne(
      "tenants",
      { id: tenantId, previousData: record ?? { id: tenantId } },
      {
        onSuccess: () => {
          setOpen(false);
          notify(`Tenant "${tenantId}" deleted`, { type: "info" });
          window.location.href = `${getBasePath()}/tenants`;
        },
        onError: (error) => {
          setOpen(false);
          const message =
            error instanceof Error ? error.message : "Failed to delete tenant";
          notify(message, { type: "error" });
        },
      },
    );
  };

  return (
    <div className="mt-6 rounded-md border border-destructive/40 p-4">
      <h3 className="text-base font-semibold text-destructive">Danger zone</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        Permanently delete this tenant and all its data, including any
        provisioned worker or database. This cannot be undone.
      </p>
      <Button
        variant="outline"
        type="button"
        className={cn("mt-3", DESTRUCTIVE_OUTLINE)}
        disabled={isPending}
        onClick={() => setOpen(true)}
      >
        <Trash className="size-4" />
        Delete tenant
      </Button>
      <Confirm
        isOpen={open}
        title={`Delete tenant "${tenantId}"?`}
        content="This will permanently remove the tenant and trigger deprovisioning of any associated infrastructure. This action cannot be undone."
        confirm="Delete tenant"
        confirmColor="warning"
        ConfirmIcon={Trash}
        onConfirm={handleConfirm}
        onClose={() => setOpen(false)}
        loading={isPending}
      />
    </div>
  );
}

/** Where this tenant's config comes from. The control plane has no parent. */
function InheritanceSection() {
  const record = useRecordContext<TenantSettingsRecord>();
  if (record?.is_control_plane) return null;
  return (
    <FormSection
      title="Inheritance"
      description="How this tenant takes config from its parent. Only the control plane can change these."
    >
      <ConfigSyncInput />
      <ParentTenantInput />
      <SyncStatusCard />
    </FormSection>
  );
}

export function AdvancedTab() {
  return (
    <FormSections>
      <FormSection title="Logout">
        <BooleanInput
          source="oidc_logout.rp_logout_end_session_endpoint_discovery"
          label="RP-Initiated logout end session endpoint discovery"
          helperText="Advertise end_session_endpoint in /.well-known/openid-configuration, as RP-initiated logout needs."
          defaultValue={false}
        />
      </FormSection>

      <FormSection
        title="Device flow"
        description="The user code shown on devices that sign in with the device flow. Stored for Auth0 compatibility; AuthHero always uses 8 letters for now."
      >
        <FieldPair>
          <SelectInput
            source="device_flow.charset"
            emptyText="Letters (default)"
            label="Code characters"
            choices={[
              { id: "base20", name: "Letters (BCDFGHJKLMNPQRSTVWXZ)" },
              { id: "digits", name: "Digits" },
            ]}
          />
          <TextInput
            source="device_flow.mask"
            placeholder="****-****"
            label="Code mask"
            validate={(value: unknown) =>
              typeof value === "string" && value.length > 20
                ? "At most 20 characters"
                : undefined
            }
            helperText="How the code is grouped, at most 20 characters."
          />
        </FieldPair>
      </FormSection>

      <FormSection title="Sandbox">
        <FieldPair>
          <TextInput source="sandbox_version" label="Sandbox version" />
          <TextArrayInput
            source="sandbox_versions_available"
            label="Available sandbox versions"
            placeholder="Type a version and press Enter"
          />
        </FieldPair>
      </FormSection>

      <InheritanceSection />
      <DeleteTenantSection />
    </FormSections>
  );
}
