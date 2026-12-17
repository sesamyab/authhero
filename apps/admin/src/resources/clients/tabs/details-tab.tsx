import { useInput } from "ra-core";
import {
  BooleanInput,
  SelectInput,
  TextArrayInput,
  TextInput,
} from "@/components/admin";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";
import { ClientSecretInput } from "../client-secret-input";
import { MetadataInput } from "@/components/MetadataInput";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useClientShape } from "../use-client-shape";
import { BackchannelLogoutSection } from "./backchannel-logout-section";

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
      <Label>Grant types</Label>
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

export function DetailsTab() {
  const shape = useClientShape();
  return (
    <FormSections>
      <FormSection title="Application">
        <TextInput source="name" />
        {shape.showSecret && <ClientSecretInput />}
      </FormSection>

      {shape.showCallbacks && (
        <FormSection
          title="Application URIs"
          description="Where this application may send users and call from. Type a URL and press Enter."
        >
          <TextArrayInput
            source="callbacks"
            label="Allowed callback URLs"
            helperText="Where users may be sent back to after signing in."
          />
          <TextArrayInput
            source="allowed_logout_urls"
            label="Allowed logout URLs"
            helperText="Where users may be sent after logging out."
          />
          <TextArrayInput
            source="web_origins"
            label="Allowed web origins"
            helperText="Origins that may call the authentication API from a browser."
          />
        </FormSection>
      )}

      <BackchannelLogoutSection />

      {shape.isInteractive && (
        <FormSection
          title="Login page"
          description="What users see when they sign in to this application."
        >
          <FieldPair>
            <TextInput
              source="client_metadata.tos_uri"
              label="Terms of service URL"
              placeholder="https://example.com/terms"
              helperText="Overrides the tenant default under Branding → Legal links."
            />
            <TextInput
              source="client_metadata.policy_uri"
              label="Privacy policy URL"
              placeholder="https://example.com/privacy"
              helperText="Overrides the tenant default under Branding → Legal links."
            />
          </FieldPair>
          <SelectInput
            source="client_metadata.email_validation"
            label="Email validation"
            choices={EMAIL_VALIDATION_CHOICES}
            // Show an unset value as Disabled without writing it: a
            // defaultValue would add it to the client on every save.
            format={(value) => value || "disabled"}
          />
          <BooleanInput
            source="hide_sign_up_disabled_error"
            label="Hide sign-up-disabled error (enumeration-safe)"
            helperText="When sign-up is disabled, don't say that the account does not exist; let the challenge fail without a reason. Harder to guess which emails have accounts, at some cost to clarity."
          />
        </FormSection>
      )}

      <FormSection title="Grants and access">
        <GrantTypesInput />
        <TextArrayInput
          source="allowed_clients"
          label="Allowed clients"
          helperText="Other applications that may request delegation tokens for this one."
        />
        <BooleanInput
          source="auth0_conformant"
          label="Auth0 conformant mode"
          helperText="Behave as Auth0 does. Turn off for strict OIDC compliance."
          defaultValue={true}
        />
      </FormSection>

      <FormSection
        title="Metadata"
        description="Your own key–value text data for this application, readable from actions."
      >
        <ClientMetadataInput />
      </FormSection>
    </FormSections>
  );
}
