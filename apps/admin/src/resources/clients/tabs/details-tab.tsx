import { useInput, useRecordContext } from "ra-core";
import {
  BooleanInput,
  DateField,
  SelectInput,
  TextArrayInput,
  TextInput,
} from "@/components/admin";
import { ClientSecretInput } from "../client-secret-input";
import { MetadataInput } from "@/components/MetadataInput";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useClientShape } from "../use-client-shape";

const GRANT_TYPE_CHOICES = [
  { id: "implicit", name: "Implicit" },
  { id: "authorization_code", name: "Authorization Code" },
  { id: "refresh_token", name: "Refresh Token" },
  { id: "urn:ietf:params:oauth:grant-type:device_code", name: "Device Code" },
  { id: "client_credentials", name: "Client Credentials" },
  { id: "password", name: "Password" },
  { id: "mfa", name: "MFA" },
  {
    id: "http://auth0.com/oauth/grant-type/passwordless/otp",
    name: "Passwordless OTP",
  },
  {
    id: "urn:ietf:params:oauth:grant-type:token-exchange",
    name: "Token Exchange",
  },
];

// Short ids this form saved before it switched to the canonical wire values
// the token endpoint compares against. Stored values are folded into their
// wire form on read, so old records render checked and migrate on the next
// save. The token endpoint accepts both, so nothing breaks in between.
const LEGACY_GRANT_TYPE_IDS: Record<string, string> = {
  device_code: "urn:ietf:params:oauth:grant-type:device_code",
  passwordless_otp: "http://auth0.com/oauth/grant-type/passwordless/otp",
};

const EMAIL_VALIDATION_CHOICES = [
  { id: "disabled", name: "Disabled" },
  { id: "enabled", name: "Enabled" },
  { id: "enforced", name: "Enforced" },
];

// Per-client override of the tenant's login version. Radix
// Select can't hold an empty value, so "inherit" stands in for "no key" in the
// UI and is parsed back to "" (which the edit transform drops on save).
// client_metadata keys that have dedicated inputs on this tab.
const KEPT_METADATA_KEYS = ["email_validation", "tos_uri", "policy_uri"];

// Free-form key/value rows of client_metadata. The keys with their own inputs
// above are hidden here and kept as they are. So are the legacy
// `disable_sign_ups` (now stored on the connection) and the removed
// `universal_login_version`, so they don't show as rows; transformClient drops
// both on save.
const HIDDEN_METADATA_KEYS = [
  ...KEPT_METADATA_KEYS,
  "disable_sign_ups",
  "universal_login_version",
];

export function ClientMetadataInput() {
  return (
    <MetadataInput
      source="client_metadata"
      label="Application metadata"
      helperText="Custom text values available on the application, for example in actions and hooks."
      hiddenKeys={HIDDEN_METADATA_KEYS}
      stringValuesOnly
    />
  );
}

function GrantTypesInput() {
  const { field } = useInput({ source: "grant_types" });
  const selected: string[] = Array.isArray(field.value)
    ? field.value.map(
        (granted: string) => LEGACY_GRANT_TYPE_IDS[granted] ?? granted,
      )
    : [];

  const toggle = (id: string, checked: boolean) => {
    const next = checked ? [...selected, id] : selected.filter((g) => g !== id);
    field.onChange(next);
  };

  return (
    <div className="flex flex-col gap-2">
      <Label>Grant Types</Label>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {GRANT_TYPE_CHOICES.map((choice) => {
          const id = `grant-type-${choice.id}`;
          return (
            <label
              key={choice.id}
              htmlFor={id}
              className="flex items-center gap-2 text-sm"
            >
              <Checkbox
                id={id}
                checked={selected.includes(choice.id)}
                onCheckedChange={(v) => toggle(choice.id, v === true)}
              />
              {choice.name}
            </label>
          );
        })}
      </div>
    </div>
  );
}

function Timestamps() {
  const record = useRecordContext();
  if (!record) return null;
  return (
    <div className="grid grid-cols-2 gap-4 mt-2">
      <div>
        <Label className="text-xs text-muted-foreground">Created at</Label>
        <div className="text-sm">
          <DateField source="created_at" showTime />
        </div>
      </div>
      <div>
        <Label className="text-xs text-muted-foreground">Updated at</Label>
        <div className="text-sm">
          <DateField source="updated_at" showTime />
        </div>
      </div>
    </div>
  );
}

export function DetailsTab() {
  const shape = useClientShape();
  return (
    <div className="flex flex-col gap-3">
      <TextInput source="id" readOnly />
      <TextInput source="name" />
      {shape.showSecret && <ClientSecretInput />}
      <BooleanInput
        source="auth0_conformant"
        label="Auth0 Conformant Mode"
        helperText="Enable Auth0-compatible behavior. Disable for strict OIDC compliance."
        defaultValue={true}
      />
      {shape.isInteractive && (
        <>
          <BooleanInput
            source="hide_sign_up_disabled_error"
            label="Hide sign-up-disabled error (enumeration-safe)"
            helperText="When the password connection has disable_signup=true, suppress the explicit account-does-not-exist error and let the OTP/password challenge fail generically. Mitigates email enumeration at the cost of UX clarity."
          />
          <SelectInput
            source="client_metadata.email_validation"
            label="Email validation"
            choices={EMAIL_VALIDATION_CHOICES}
            defaultValue="disabled"
          />
          <TextInput
            source="client_metadata.tos_uri"
            label="Terms of service URL"
            helperText="Shown as a link on the login page. Overrides the tenant default (Branding → Legal links). Falls back to the older termsAndConditionsUrl metadata key."
          />
          <TextInput
            source="client_metadata.policy_uri"
            label="Privacy policy URL"
            helperText="Shown as a link on the login page. Overrides the tenant default (Branding → Legal links)."
          />
        </>
      )}
      <ClientMetadataInput />
      <GrantTypesInput />
      {shape.showCallbacks && (
        <>
          <TextArrayInput source="callbacks" label="Callbacks" />
          <TextArrayInput
            source="allowed_logout_urls"
            label="Allowed Logout URLs"
          />
          <TextArrayInput source="web_origins" label="Web Origins" />
        </>
      )}
      <TextArrayInput source="allowed_clients" label="Allowed Clients" />
      <Timestamps />
    </div>
  );
}
