import { Create, TextInput } from "@/components/admin";
import { SimpleForm } from "@/components/SimpleForm";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";

export function OrganizationCreate() {
  return (
    <Create>
      <SimpleForm>
        <FormSections>
          <FormSection title="Organization">
            <FieldPair>
              <TextInput source="name" required />
              <TextInput source="display_name" />
            </FieldPair>
            <TextInput source="description" multiline />
          </FormSection>
        </FormSections>
      </SimpleForm>
    </Create>
  );
}
