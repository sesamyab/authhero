import { useState, type ReactNode } from "react";
import { useNotify, useRecordContext, useRefresh } from "ra-core";
import { useFormContext, useWatch } from "react-hook-form";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SelectInput } from "./select-input";
import { useHasKnownChildren } from "@/hooks/useHasChildren";
import { useTenantId } from "@/TenantContext";
import { IMAGE_COMPANIONS, getInheritance, getPath } from "./inheritance";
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
  // The light image a dark image or the powered-by link belongs to.
  const lightSource = IMAGE_COMPANIONS.find(
    ([, companion]) => companion === source,
  )?.[0];
  const light = useWatch({ name: lightSource ?? "favicon_url" });
  const toggle = useWatch({ name: "dark_mode_toggle" });
  const { setValue } = useFormContext();
  let inherited = inheritance
    ? getPath(inheritance.inherited.branding, source)
    : undefined;
  // As at runtime: a dark image or the powered-by link is not inherited next
  // to the tenant's own light image: one that differs from the inherited, or
  // the stored one left unchanged (a Reset of the light image makes it
  // inherited again).
  if (
    lightSource &&
    !isUnset(light) &&
    (light !== getPath(inheritance?.inherited.branding, lightSource) ||
      light === inheritance?.own_branding[lightSource])
  ) {
    inherited = undefined;
  }

  if (!inheritance || isUnset(inherited)) return <>{children}</>;

  // The color scheme and its theme switch are one choice: an overridden
  // switch (unset means on) overrides the scheme too.
  const switchOverridden =
    source === "dark_mode" &&
    (toggle !== false) !==
      (getPath(inheritance.inherited.branding, "dark_mode_toggle") !== false);
  const isInherited =
    !switchOverridden &&
    (isUnset(value) || JSON.stringify(value) === JSON.stringify(inherited));
  return (
    <span className="inline-flex items-center gap-2">
      {children}
      {isInherited ? (
        <span
          className={`${FIELD_PILL} ${INHERITED_ALERT}`}
          title={`Inherited from ${inheritance.control_plane_tenant_id}`}
        >
          Inherited
        </span>
      ) : (
        <span
          className={`${FIELD_PILL} ${OVERRIDE_ALERT}`}
          title={`This tenant overrides ${inheritance.control_plane_tenant_id}'s value`}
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
              // The color scheme and its theme switch are one choice: reset
              // both (null unsets a switch the control plane doesn't set).
              if (source === "dark_mode") {
                setValue(
                  "dark_mode_toggle",
                  getPath(inheritance.inherited.branding, "dark_mode_toggle") ??
                    null,
                  { shouldDirty: true },
                );
              }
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
 * Where the tenant's theme comes from: its own, or (while it stores none)
 * the one it inherits from its control plane, named by `from`.
 */
export function useThemeSource(): { inherited: boolean; from?: string } {
  const inheritance = getInheritance(useRecordContext());
  if (!inheritance?.inherited.theme || inheritance.own.theme) {
    return { inherited: false };
  }
  return {
    inherited: true,
    from: inheritance.control_plane_tenant_id ?? undefined,
  };
}

/** "From the theme", or "From main's theme" while the theme is inherited. */
export function useThemeLabel(): string {
  const { inherited, from } = useThemeSource();
  return inherited && from ? `From ${from}'s theme` : "From the theme";
}

/**
 * "Inherited" for a theme field that still shows the value the tenant
 * inherits from its control plane, for the colour fields' badge.
 */
export function useInheritedThemeBadge(source: string): string | undefined {
  const inheritance = getInheritance(useRecordContext());
  const value = useWatch({ name: source });
  if (!inheritance?.inherited.theme || inheritance.own.theme) return undefined;
  const inherited = getPath(
    inheritance.inherited.theme,
    source.replace(/^themes\./, ""),
  );
  return !isUnset(inherited) && value === inherited ? "Inherited" : undefined;
}

/**
 * Whether the theme or universal login template is inherited whole from the
 * control plane (the tenant stores none). Such a tab is read-only until the
 * user chooses to customize it.
 */
export function useInheritsRow(kind: "theme" | "template"): boolean {
  const inheritance = getInheritance(useRecordContext());
  const key = kind === "theme" ? "theme" : "universal_login_template";
  return !!inheritance?.inherited[key] && !inheritance.own[key];
}

/**
 * Says whether the theme or universal login template is inherited from the
 * control plane. While it is, the tab is read-only and this offers to
 * customize it; a tenant with its own copy can reset it to inherit again.
 */
export function InheritedRowNotice({
  kind,
  locked,
  onCustomize,
}: {
  kind: "theme" | "template";
  /** The tab is read-only because the row is inherited. */
  locked?: boolean;
  onCustomize?: () => void;
}) {
  const record = useRecordContext();
  const inheritance = getInheritance(record);
  const tenantId = useTenantId() ?? "";
  const notify = useNotify();
  const refresh = useRefresh();
  const [busy, setBusy] = useState(false);
  if (!inheritance) return null;

  const key = kind === "theme" ? "theme" : "universal_login_template";
  const label = kind === "theme" ? "theme" : "universal login template";
  const from = inheritance.control_plane_tenant_id;
  const own = inheritance.own[key];
  if (!inheritance.inherited[key]) {
    // The control plane has no template either: say the built-in one is used.
    if (kind !== "template" || own) return null;
    return (
      <Alert className={`mb-4 ${INHERITED_ALERT}`}>
        <AlertDescription className="block text-sm text-sky-900 dark:text-sky-200">
          Uses the built-in template, as {from} has none. Saving a template
          stores one for this tenant.
        </AlertDescription>
      </Alert>
    );
  }

  const reset = async () => {
    if (
      !window.confirm(
        `Delete this tenant's own ${label}? It will inherit ${from}'s again.`,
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
            This tenant overrides {from}&apos;s {label}.{" "}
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
        ) : locked ? (
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span>
              This {label} is inherited from {from}, so it is read-only here.
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="bg-white dark:bg-transparent"
              onClick={onCustomize}
            >
              Customize for this tenant
            </Button>
          </span>
        ) : (
          <>
            Editing a copy of {from}&apos;s {label}. Saving stores it for this
            tenant, which then no longer follows {from}.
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
