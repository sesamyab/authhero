import { TextInput } from "@/components/admin";
import { FormSection, FormSections } from "@/components/FormSection";

export function SsoTab() {
  return (
    <FormSections>
      <FormSection
        title="SAML2 web app"
        description="Configure this client as a SAML 2.0 Service Provider. These settings control how SAML assertions are generated when this client initiates a SAML login flow."
      >
        <TextInput
          source="addons.samlp.audience"
          placeholder="The client ID (default)"
          label="Audience (entity ID)"
          helperText="The intended recipient of the SAML assertion. Typically the Service Provider's Entity ID or Issuer URI."
        />
        <TextInput
          source="addons.samlp.destination"
          placeholder="https://sp.example.com/saml/acs"
          label="Destination (ACS URL)"
          helperText="The Service Provider's Assertion Consumer Service URL where the SAML response will be POSTed."
        />
        <TextInput
          source="addons.samlp.issuer"
          label="IdP entity ID (issuer)"
          placeholder="Set automatically when SAML is first enabled"
          helperText="The entity ID AuthHero publishes in its IdP metadata and sends as the Issuer of assertions. Service providers trust it, so don't change it for a live integration. Left empty on clients configured before it existed, which keep using the server's ISSUER."
        />
        <TextInput
          source="addons.samlp.signingCert"
          label="Request signing certificate"
          multiline
          rows={4}
          helperText="Optional. The Service Provider's X.509 certificate (PEM). When set, SAML authentication and logout requests must be signed with it."
        />
        <TextInput
          source="addons.samlp.mappings"
          label="Attribute mappings"
          multiline
          helperText='JSON object mapping user profile fields to SAML attribute names. Example: {"email": "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress"}'
          format={(value: unknown) =>
            value ? JSON.stringify(value, null, 2) : ""
          }
          parse={(value: string) => {
            if (!value) return {};
            try {
              return JSON.parse(value);
            } catch {
              throw new Error("Invalid JSON");
            }
          }}
        />
      </FormSection>
    </FormSections>
  );
}
