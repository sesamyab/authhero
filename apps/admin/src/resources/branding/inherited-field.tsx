import { useState, type ReactNode } from "react";
import { useNotify, useRecordContext, useRefresh } from "ra-core";
import { useFormContext, useWatch } from "react-hook-form";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SelectInput } from "@/components/admin";
import { useHasKnownChildren } from "@/hooks/useHasChildren";
import { useTenantId } from "@/TenantContext";
import { getInheritance, getPath } from "./inheritance";
import { getApiUrl, getHttpClient } from "./previewClient";

const isUnset = (v: unknown) => v === undefined || v === null || v === "";

// Same light blue as the inherited-row alert (`InheritedFieldset`).
const INHERITED_ALERT =
  "border-sky-600/30 bg-sky-50 text-sky-950 dark:border-sky-500/30 dark:bg-sky-950/40 dark:text-sky-100";
// The same box in amber for a value the tenant overrides.
const OVERRIDE_ALERT =
  "border-amber-600/30 bg-amber-50 text-amber-950 dark:border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-100";
const FIELD_PILL =
  "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-normal leading-4";

/**
 * A branding field's label plus, for a tenant that inherits from a control
 * plane, a pill right after it: "Inherited", or "Overridden" with a "Reset"
 * back to the inherited value. Saving a field that equals the inherited value
 * clears the tenant's own.
 */
export function InheritedLabel({
  source,
  children,
}: {
  source: string;
  children: ReactNode;
}) {
  const record = useRecordContext();
  const inheritance = getInheritance(record);
  const value = useWatch({ name: source });
  const favicon = useWatch({ name: "favicon_url" });
  const { setValue } = useFormContext();
  let inherited = inheritance
    ? getPath(inheritance.inherited.branding, source)
    : undefined;
  // As at runtime: the dark favicon is not inherited next to the tenant's own
  // light favicon: one that differs from the inherited, or the stored one left
  // unchanged (a Reset of the light favicon makes the dark one inherited).
  if (
    source === "favicon_url_dark" &&
    !isUnset(favicon) &&
    (favicon !== getPath(inheritance?.inherited.branding, "favicon_url") ||
      favicon === inheritance?.own_branding.favicon_url)
  ) {
    inherited = undefined;
  }

  if (!inheritance || isUnset(inherited)) return <>{children}</>;

  const isInherited =
    isUnset(value) || JSON.stringify(value) === JSON.stringify(inherited);
  return (
    <span className="inline-flex items-center gap-2">
      {children}
      {isInherited ? (
        <span
          className={`${FIELD_PILL} ${INHERITED_ALERT}`}
          title="Inherited from the control plane"
        >
          Inherited
        </span>
      ) : (
        <span
          className={`${FIELD_PILL} ${OVERRIDE_ALERT}`}
          title="This tenant overrides the control plane value"
        >
          Overridden
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0 text-[11px] font-medium text-amber-900 underline dark:text-amber-200"
            onClick={(event) => {
              // The pill sits inside the field's <label>; keep the click
              // from focusing the input.
              event.preventDefault();
              setValue(source, inherited, {
                shouldDirty: true,
                shouldTouch: true,
              });
            }}
          >
            Reset
          </Button>
        </span>
      )}
    </span>
  );
}

/**
 * Says whether the theme or universal login template is inherited from the
 * control plane, and offers to drop the tenant's own copy to inherit again.
 */
export function InheritedRowNotice({ kind }: { kind: "theme" | "template" }) {
  const record = useRecordContext();
  const inheritance = getInheritance(record);
  const tenantId = useTenantId() ?? "";
  const notify = useNotify();
  const refresh = useRefresh();
  const [busy, setBusy] = useState(false);
  if (!inheritance) return null;

  const key = kind === "theme" ? "theme" : "universal_login_template";
  const label = kind === "theme" ? "theme" : "universal login template";
  if (!inheritance.inherited[key]) return null;
  const own = inheritance.own[key];

  const reset = async () => {
    if (
      !window.confirm(
        `Delete this tenant's own ${label}? It will inherit the control plane's again.`,
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const path =
        kind === "theme" ? "themes/default" : "templates/universal-login";
      await getHttpClient(tenantId)(`${getApiUrl()}/api/v2/branding/${path}`, {
        method: "DELETE",
        headers: new Headers({ "tenant-id": tenantId }),
      });
      notify(`Reset the ${label} to the inherited one`, { type: "success" });
      refresh();
      if (kind === "template") window.location.reload();
    } catch {
      notify(`Failed to reset the ${label}`, { type: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Alert className={`mb-4 ${own ? OVERRIDE_ALERT : INHERITED_ALERT}`}>
      <AlertDescription
        className={`block text-sm ${own ? "text-amber-900 dark:text-amber-200" : "text-sky-900 dark:text-sky-200"}`}
      >
        {own ? (
          <>
            This tenant overrides the control plane&apos;s {label}.{" "}
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0 align-baseline text-sm font-medium text-amber-900 underline dark:text-amber-200"
              disabled={busy}
              onClick={reset}
            >
              Reset to inherited
            </Button>
          </>
        ) : (
          <>
            Inherited from control plane
            {kind === "theme"
              ? ". Saving a change stores a copy of the theme for this tenant."
              : ". Saving a template stores one for this tenant."}
          </>
        )}
      </AlertDescription>
    </Alert>
  );
}

/**
 * On a tenant with child tenants: whether they inherit its branding, theme
 * and universal login template (the branding row's `scope`). Unset shares.
 */
export function BrandingSharingField() {
  const hasChildren = useHasKnownChildren();
  if (!hasChildren) return null;
  return (
    <div className="flex flex-col gap-1 rounded-md border p-3">
      <div className="text-sm font-medium">Child tenants</div>
      <SelectInput
        source="scope"
        label="Branding for child tenants"
        choices={[
          { id: "shared", name: "Shared - children inherit this look" },
          { id: "local", name: "Not shared - each child has its own look" },
        ]}
        emptyText="Not set (shared)"
        helperText="Covers branding, the theme and the universal login template. A child's own values always win; without sharing, children start from the built-in default."
      />
    </div>
  );
}
