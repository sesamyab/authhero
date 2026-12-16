import { TextInput } from "@/components/admin";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";
import { MetadataInput } from "@/components/MetadataInput";

export function DetailsTab() {
  return (
    <FormSections>
      <FormSection title="Organization">
        <FieldPair>
          <TextInput source="name" required />
          <TextInput source="display_name" />
        </FieldPair>
        <TextInput source="description" multiline />
      </FormSection>

      <FormSection
        title="Branding"
        description="Used on the login pages when users sign in to this organization."
      >
        <TextInput
          source="branding.logo_url"
          label="Logo URL"
          placeholder="https://example.com/logo.png"
        />
        <FieldPair>
          <TextInput
            source="branding.colors.primary"
            label="Primary color"
            placeholder="#0059d6"
          />
          <TextInput
            source="branding.colors.page_background"
            label="Page background color"
            placeholder="#000000"
          />
        </FieldPair>
      </FormSection>

      <FormSection
        title="Metadata"
        description="Custom data stored on the organization."
      >
        <MetadataInput source="metadata" label="Organization metadata" />
      </FormSection>
    </FormSections>
  );
}
