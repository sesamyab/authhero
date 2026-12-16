import { TextInput } from "@/components/admin";
import { FormSection, FormSections } from "@/components/FormSection";

export function DetailsTab() {
  return (
    <FormSections>
      <FormSection title="Role">
        <TextInput source="name" required />
        <TextInput source="description" multiline />
      </FormSection>
    </FormSections>
  );
}
