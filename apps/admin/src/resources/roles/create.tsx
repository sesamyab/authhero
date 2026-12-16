import { Create, TextInput } from "@/components/admin";
import { SimpleForm } from "@/components/SimpleForm";
import { FormSection, FormSections } from "@/components/FormSection";

export function RoleCreate() {
  return (
    <Create>
      <SimpleForm>
        <FormSections>
          <FormSection title="Role">
            <TextInput source="name" required />
            <TextInput source="description" multiline />
          </FormSection>
        </FormSections>
      </SimpleForm>
    </Create>
  );
}
