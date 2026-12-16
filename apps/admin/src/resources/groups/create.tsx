import { Create, TextInput } from "@/components/admin";
import { SimpleForm } from "@/components/SimpleForm";
import { FormSection, FormSections } from "@/components/FormSection";

/**
 * Creates a tenant group (`POST /api/v2/groups`, an AuthHero extension).
 * Connection groups are created by SCIM or directory sync.
 */
export function GroupCreate() {
  return (
    <Create>
      <SimpleForm>
        <FormSections>
          <FormSection
            title="Group"
            description="Creates a tenant group whose members you manage here. Groups from an identity provider are provisioned on their connection, over SCIM or directory sync."
          >
            <TextInput
              source="name"
              required
              helperText="1–128 characters, any language or emoji, unique among tenant groups"
            />
            <TextInput source="description" multiline />
          </FormSection>
        </FormSections>
      </SimpleForm>
    </Create>
  );
}
