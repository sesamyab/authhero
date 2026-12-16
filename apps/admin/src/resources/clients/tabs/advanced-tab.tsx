import { useInput } from "ra-core";
import { BooleanInput, SelectInput } from "@/components/admin";
import { FormSection, FormSections } from "@/components/FormSection";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

const CUSTOM_AUTHENTICATION = "custom_authentication";

// Not a BooleanInput: that one writes `false` into an untouched field, which
// would send `token_exchange.allow_any_profile_of_type: false` on every save.
// This only writes when toggled, and always writes the array shape.
function CustomTokenExchangeToggle() {
  const { field } = useInput({
    source: "token_exchange.allow_any_profile_of_type",
  });
  const enabled =
    Array.isArray(field.value) && field.value.includes(CUSTOM_AUTHENTICATION);

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Switch
          id="custom-token-exchange"
          checked={enabled}
          onCheckedChange={(checked) =>
            field.onChange(checked ? [CUSTOM_AUTHENTICATION] : [])
          }
        />
        <Label htmlFor="custom-token-exchange">Custom token exchange</Label>
      </div>
      <p className="text-sm text-muted-foreground">
        Let this application exchange subject tokens at /oauth/token through the
        tenant&apos;s Custom Token Exchange profiles.
      </p>
    </div>
  );
}

const TOKEN_ENDPOINT_AUTH_METHOD_CHOICES = [
  { id: "none", name: "None (public client, PKCE)" },
  { id: "client_secret_basic", name: "Basic (HTTP Basic header)" },
  { id: "client_secret_post", name: "Post (form body)" },
  { id: "client_secret_jwt", name: "JWT signed with client secret (HS256)" },
  {
    id: "private_key_jwt",
    name: "JWT signed with private key (asymmetric)",
  },
];

export function AdvancedTab() {
  return (
    <FormSections>
      <FormSection title="Authentication">
        <SelectInput
          source="token_endpoint_auth_method"
          label="Token endpoint authentication method"
          choices={TOKEN_ENDPOINT_AUTH_METHOD_CHOICES}
          helperText="How the application authenticates at /oauth/token. SPAs and native apps use None; web apps and machine-to-machine apps usually Basic or Post. JWT methods need a jwks_uri."
        />
        <BooleanInput
          source="is_first_party"
          label="First party application"
          helperText="Trusted applications that don't ask users for consent to standard scopes."
        />
        <BooleanInput
          source="sso_disabled"
          label="SSO disabled"
          helperText="Don't reuse an existing sign-in; users sign in every time."
        />
      </FormSection>

      <FormSection
        title="Protocol"
        description="How closely this application follows the OAuth and OIDC specifications."
      >
        <BooleanInput
          source="oidc_conformant"
          label="OIDC conformant"
          helperText="Follow the OIDC specification strictly. Affects token claims, scopes and other protocol behavior."
        />
        <CustomTokenExchangeToggle />
      </FormSection>
    </FormSections>
  );
}
