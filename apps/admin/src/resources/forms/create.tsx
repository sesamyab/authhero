import { Create, TextInput } from "@/components/admin";
import { SimpleForm } from "@/components/SimpleForm";
import { FormSection, FormSections } from "@/components/FormSection";

export function FormCreate() {
  return (
    <Create>
      <SimpleForm>
        <FormSections>
          <FormSection title="Form">
            <TextInput source="name" required />
          </FormSection>
        </FormSections>
      </SimpleForm>
    </Create>
  );
}
