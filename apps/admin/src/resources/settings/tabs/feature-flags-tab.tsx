import { useWatch } from "react-hook-form";
import { BooleanInput } from "@/components/admin";
import { FormSection, FormSections } from "@/components/FormSection";

/** Flags kept for Auth0 compatibility; few tenants need them. */
const LEGACY_FLAGS = [
  [
    "allow_legacy_delegation_grant_types",
    "Allow Legacy Delegation Grant Types",
  ],
  ["allow_legacy_ro_grant_types", "Allow legacy RO grant types"],
  ["allow_legacy_tokeninfo_endpoint", "Allow legacy token info endpoint"],
  ["enable_legacy_profile", "Enable legacy profile"],
  ["enable_legacy_logs_search_v2", "Enable legacy logs search v2"],
  ["enable_idtoken_api2", "Enable ID token API v2"],
  ["enable_pipeline2", "Enable pipeline 2"],
  ["enable_apis_section", "Enable APIs section"],
  ["dashboard_log_streams_next", "Dashboard log streams next"],
  ["dashboard_insights_view", "Dashboard insights view"],
  ["disable_fields_map_fix", "Disable fields map fix"],
] as const;

function LegacyFlags() {
  const flags = useWatch({ name: "flags" }) as
    | Record<string, unknown>
    | undefined;
  const enabled = LEGACY_FLAGS.filter(([key]) => flags?.[key] === true).length;
  return (
    <FormSection
      collapsible
      // Open when one is on, so a legacy behaviour in use is never hidden.
      defaultOpen={enabled > 0}
      title="Legacy and Auth0 compatibility"
      description={
        enabled > 0
          ? `${enabled} on. Older Auth0 behaviors and dashboard flags.`
          : "Older Auth0 behaviors and dashboard flags. All off."
      }
    >
      {LEGACY_FLAGS.map(([key, label]) => (
        <BooleanInput key={key} source={`flags.${key}`} label={label} />
      ))}
    </FormSection>
  );
}

export function FeatureFlagsTab() {
  return (
    <FormSections>
      <FormSection title="Sign-in and tokens">
        <BooleanInput
          source="allow_organization_name_in_authentication_api"
          label="Allow organization name in authentication API"
          helperText="Accept organization names as well as IDs at /authorize, and add an org_name claim to tokens."
        />
        <BooleanInput
          source="flags.inherit_global_permissions_in_organizations"
          label="Inherit tenant permissions in organizations"
          helperText="Organization-scoped tokens also carry the user's tenant-level permissions."
        />
        <BooleanInput
          source="flags.include_groups_claim"
          label="Groups claim in access tokens"
          helperText="AuthHero extension. Adds the names of the user's groups, and the groups they are nested in, to access tokens. An API can override this under APIs → RBAC."
        />
        <BooleanInput
          source="flags.use_scope_descriptions_for_consent"
          label="Use scope descriptions for consent"
        />
        <BooleanInput
          source="flags.revoke_refresh_token_grant"
          label="Revoke refresh token grant"
        />
        <BooleanInput
          source="flags.enable_public_signup_user_exists_error"
          label="Enable public signup user exists error"
        />
        <BooleanInput
          source="flags.mfa_show_factor_list_on_enrollment"
          label="MFA show factor list on enrollment"
        />
      </FormSection>

      <FormSection
        title="Client registration"
        description="How applications can register themselves."
      >
        <BooleanInput
          source="flags.enable_dynamic_client_registration"
          label="Enable dynamic client registration"
        />
        <BooleanInput
          source="flags.dcr_require_initial_access_token"
          label="Require initial access token for DCR"
          helperText="AuthHero extension. When on, /oidc/register needs an RFC 7591 initial access token. Turn it on when nothing rate-limits /oidc/register."
        />
        <BooleanInput
          source="flags.client_id_metadata_document_registration"
          label="Client ID metadata document registration"
          helperText="Clients may use an https URL as their client_id; its metadata is fetched when they sign in, with no registration."
        />
        <BooleanInput
          source="flags.enable_client_connections"
          label="Enable client connections"
        />
      </FormSection>

      <FormSection title="Email and security">
        <BooleanInput
          source="flags.enable_custom_domain_in_emails"
          label="Enable custom domain in emails"
        />
        <BooleanInput
          source="flags.enable_adfs_waad_email_verification"
          label="Enable ADFS WAAD email verification"
        />
        <BooleanInput
          source="flags.disable_clickjack_protection_headers"
          label="Disable clickjack protection headers"
        />
        <BooleanInput
          source="flags.disable_management_api_sms_obfuscation"
          label="Disable Management API SMS obfuscation"
        />
      </FormSection>

      <LegacyFlags />
    </FormSections>
  );
}
