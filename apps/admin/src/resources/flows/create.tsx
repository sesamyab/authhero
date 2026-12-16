import { Create, TextInput } from "@/components/admin";
import { SimpleForm } from "@/components/SimpleForm";
import { FormSection, FormSections } from "@/components/FormSection";

export function FlowCreate() {
  return (
    <Create>
      <SimpleForm>
        <FormSections>
          <FormSection title="Flow">
            <TextInput source="name" required />
          </FormSection>
        </FormSections>
      </SimpleForm>
    </Create>
  );
}
