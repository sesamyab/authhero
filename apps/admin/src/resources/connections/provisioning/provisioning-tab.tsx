import { useRecordContext } from "ra-core";
import { Lock } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useInheritedRow } from "@/components/inheritance/InheritedFieldset";
import { Strategy } from "@/utils/Strategy";
import { DirectorySync } from "./directory-sync";
import { ScimProvisioning } from "./scim-provisioning";
import { supportsScim } from "./scim-support";

interface ConnectionRecord {
  id?: string;
  name?: string;
  strategy?: string;
  options?: Record<string, unknown> | null;
}

/** Whether a connection gets the Provisioning tab. */
export function hasProvisioningTab(strategy: unknown): boolean {
  return strategy === Strategy.GOOGLE_APPS || supportsScim(strategy);
}

/**
 * The connection's Provisioning tab: users and groups from the identity
 * provider, pushed in over SCIM or, for Google Workspace, fetched by
 * directory sync. Each kind is its own component.
 */
export function ProvisioningTab() {
  const record = useRecordContext<ConnectionRecord>();
  const row = useInheritedRow();
  if (!record?.id) return null;

  // SCIM settings and tokens are this tenant's own and are not synced from a
  // parent, but a connection the parent locked stays read-only here too, as
  // on the other tabs. Each control honours `readOnly` itself rather than a
  // disabled fieldset, so the endpoint URL can still be copied.
  const readOnly = row.locked;

  return (
    <div className="flex flex-col gap-4">
      {row.inherited && (
        <Alert className="border-sky-600/30 bg-sky-50 text-sky-950 dark:border-sky-500/30 dark:bg-sky-950/40 dark:text-sky-100">
          <Lock className="h-4 w-4" />
          <AlertDescription className="block text-sky-900 dark:text-sky-200">
            Inherited from <strong>{row.from ?? "a parent tenant"}</strong>.{" "}
            {readOnly
              ? "The parent allows no changes here, so provisioning can't be turned on or changed."
              : "Provisioning settings and tokens belong to this tenant and are not synced from the parent."}
          </AlertDescription>
        </Alert>
      )}
      {record.strategy === Strategy.GOOGLE_APPS ? (
        <DirectorySync connectionId={record.id} readOnly={readOnly} />
      ) : (
        <ScimProvisioning
          connectionId={record.id}
          connectionName={record.name ?? record.id}
          strategy={record.strategy}
          connectionOptions={record.options ?? undefined}
          readOnly={readOnly}
        />
      )}
    </div>
  );
}
