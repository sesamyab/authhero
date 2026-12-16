import { useInput, useRecordContext } from "ra-core";
import { useWatch } from "react-hook-form";
import { BooleanInput, SelectInput } from "@/components/admin";
import {
  FormControl,
  FormError,
  FormField,
  FormLabel,
} from "@/components/admin/form";
import { InputHelperText } from "@/components/admin/input-helper-text";
import { Input } from "@/components/ui/input";
import { FormSection, FormSections } from "@/components/FormSection";

// `options.include_groups_claim` has three states: unset follows the tenant
// flag. A select maps them to values a form can hold.
const GROUPS_CLAIM_CHOICES = [
  { id: "tenant", name: "Tenant default" },
  { id: "on", name: "On" },
  { id: "off", name: "Off" },
];

export function formatGroupsClaim(value: unknown): string {
  if (value === true) return "on";
  if (value === false) return "off";
  return "tenant";
}

export function parseGroupsClaim(value: unknown): boolean | null {
  if (value === "on") return true;
  if (value === "off") return false;
  // null, not undefined: the API merges options, so only null clears it.
  return null;
}

/** Empty means no cap, sent as null so a cap that was set is cleared. */
export function parsePermissionCap(value: string): number | null {
  if (value.trim() === "") return null;
  return Number(value);
}

/**
 * The shared NumberInput turns an empty field into 0, which for this option
 * means "never put permissions in the token". Empty must mean "no cap".
 */
function PermissionCapInput({ disabled }: { disabled: boolean }) {
  const { id, field } = useInput({
    source: "options.max_permissions_in_token",
  });
  const value: unknown = field.value;
  return (
    <FormField id={id} name={field.name}>
      <FormLabel>Maximum permissions in a token</FormLabel>
      <FormControl>
        <Input
          aria-label="No limit"
          type="number"
          min={0}
          step={1}
          placeholder="No limit"
          className="max-w-48"
          name={field.name}
          ref={field.ref}
          onBlur={field.onBlur}
          disabled={disabled}
          value={typeof value === "number" ? String(value) : ""}
          onChange={(event) =>
            field.onChange(parsePermissionCap(event.target.value))
          }
        />
      </FormControl>
      <InputHelperText helperText="AuthHero extension. When a user has more permissions on this API than this, the access token leaves out the permissions claim and carries a roles claim with the user's role names instead; the API reads the full list from GET /api/v2/users/{id}/effective-permissions. Empty means no limit." />
      <FormError />
    </FormField>
  );
}

export function RbacTab() {
  const record = useRecordContext<{ is_system?: boolean }>();
  const isSystem = !!record?.is_system;
  const enforcePolicies = useWatch({ name: "options.enforce_policies" });
  const tokenDialect = useWatch({ name: "options.token_dialect" });

  return (
    <FormSections>
      <FormSection
        title="Role-based access control"
        description="Whether this API checks the permissions users get from their roles, and how they reach the access token."
      >
        <BooleanInput
          source="options.enforce_policies"
          label="Enable RBAC"
          helperText="Enable Role-Based Access Control for this resource server"
          disabled={isSystem}
        />
        <BooleanInput
          source="options.token_dialect"
          label="Add permissions in token"
          helperText="Include permissions directly in the access token"
          disabled={isSystem || !enforcePolicies}
          format={(value) => value === "access_token_authz"}
          parse={(checked) => (checked ? "access_token_authz" : "access_token")}
        />
        {!isSystem && (
          <PermissionCapInput
            disabled={!enforcePolicies || tokenDialect !== "access_token_authz"}
          />
        )}
      </FormSection>
      <FormSection title="Groups">
        <SelectInput
          source="options.include_groups_claim"
          label="Groups claim"
          choices={GROUPS_CLAIM_CHOICES}
          format={formatGroupsClaim}
          parse={parseGroupsClaim}
          disabled={isSystem}
          helperText="AuthHero extension. Adds a groups claim to user access tokens for this API with the names of the user's groups and every group they are nested in. Tenant default follows Settings → Feature flags."
        />
      </FormSection>
    </FormSections>
  );
}
