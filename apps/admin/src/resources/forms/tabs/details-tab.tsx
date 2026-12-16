import { TextInput } from "@/components/admin";
import { FormSection, FormSections } from "@/components/FormSection";

export function DetailsTab() {
  return (
    <FormSections>
      <FormSection title="Form">
        <TextInput source="name" required />
      </FormSection>
    </FormSections>
  );
}
