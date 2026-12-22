import { useRecordContext, useResourceContext } from "ra-core";
import { useWatch } from "react-hook-form";
import { BooleanInput, SelectInput } from "@/components/admin";
import { useHasChildren } from "@/hooks/useHasChildren";
import { hookScope } from "@/lib/hookScope";
import { isSyncedRowId, rowIdOf } from "@/lib/syncedRows";
import { FormSection } from "@/components/FormSection";

export const SCOPE_CHOICES = [
  { id: "local", name: "Only here" },
  { id: "shared", name: "Shared with tenants" },
  { id: "platform", name: "Runs for every tenant, hidden from them" },
];

export const OVERRIDE_CHOICES = [
  { id: "none", name: "Nothing - children cannot change it" },
  { id: "secrets", name: "Secrets only" },
  { id: "fields", name: "Fields - children may change it" },
];

/**
 * Publishing properties of a row (config inheritance): whether child tenants
 * receive it, and what they may change. Not shown for rows that are
 * themselves copies from a parent - the server forbids changing them there -
 * nor on a tenant without child tenants.
 */
export function PublishingFields() {
  const record = useRecordContext<{ id?: string; hook_id?: string }>();
  const isHook = useResourceContext() === "hooks";
  const [ownScope, metadata] = useWatch({ name: ["scope", "metadata"] });
  const scope = isHook ? hookScope({ scope: ownScope, metadata }) : ownScope;
  const hasChildren = useHasChildren();
  // Nobody below this tenant to receive the row, so there is nothing to set.
  if (!hasChildren || isSyncedRowId(rowIdOf(record))) return null;

  const published = scope === "shared" || scope === "platform";

  return (
    <FormSection
      title="Publishing"
      description={
        <>
          {isHook
            ? "Choose which tenants run this hook. Tenants that read this tenant's config directly follow a change right away. Tenants with a synced copy or their own database follow at their next sync."
            : "Control whether tenants below this one receive this row. Takes effect the next time their config is synced."}
        </>
      }
    >
      {isHook ? (
        <SelectInput
          source="scope"
          label="Who runs it"
          choices={SCOPE_CHOICES}
          // An old hook has no scope: show who runs it, and store a scope only
          // when another one is chosen.
          format={(value) => hookScope({ scope: value, metadata })}
          parse={(value) => value || "local"}
        />
      ) : (
        <SelectInput
          source="scope"
          label="Scope"
          choices={SCOPE_CHOICES}
          emptyText="Not set (local)"
          helperText="Unset behaves as local for new rows."
        />
      )}
      {published && (
        <>
          <SelectInput
            source="override"
            label="Override"
            choices={OVERRIDE_CHOICES}
            emptyText="Not set (fields)"
            helperText="What a child tenant may change on its copy."
          />
          <BooleanInput
            source="enforce"
            label="Enforce"
            helperText="Child tenants cannot disable or delete it."
          />
        </>
      )}
    </FormSection>
  );
}
