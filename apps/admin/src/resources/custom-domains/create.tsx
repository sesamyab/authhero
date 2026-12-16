import { Create, TextInput, SelectInput } from "@/components/admin";
import { SimpleForm } from "@/components/SimpleForm";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";
import { flattenDomainMetadata } from "@/components/custom-domains/domainMetadataUtils";

export function DomainCreate() {
  return (
    <Create transform={flattenDomainMetadata}>
      <SimpleForm>
        <FormSections>
          <FormSection title="Domain">
            <TextInput source="domain" required />
            <SelectInput
              source="type"
              defaultValue="auth0_managed_certs"
              choices={[
                {
                  id: "auth0_managed_certs",
                  name: "Auth0 Managed Certificates",
                },
                { id: "self_managed_certs", name: "Self Managed Certificates" },
              ]}
            />
            <FieldPair>
              <SelectInput
                source="domain_metadata.ssl.certificate_authority"
                label="Certificate authority"
                choices={[
                  { id: "google", name: "Google Trust Services" },
                  { id: "lets_encrypt", name: "Let's Encrypt" },
                  { id: "sectigo", name: "Sectigo" },
                  { id: "digicert", name: "DigiCert (Enterprise)" },
                ]}
              />
              <SelectInput
                source="domain_metadata.ssl.method"
                label="SSL verification method"
                defaultValue="txt"
                choices={[
                  { id: "txt", name: "TXT" },
                  { id: "http", name: "HTTP" },
                  { id: "email", name: "Email" },
                ]}
              />
            </FieldPair>
          </FormSection>
        </FormSections>
      </SimpleForm>
    </Create>
  );
}
