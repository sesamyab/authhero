import { BooleanInput, TextInput } from "@/components/admin";
import { FormSection, FormSections } from "@/components/FormSection";

export function ChangePasswordTab() {
  return (
    <FormSections>
      <FormSection
        title="Change password page"
        description="Use your own HTML for the page where users set a new password."
      >
        <BooleanInput source="change_password.enabled" label="Enabled" />
        <TextInput
          source="change_password.html"
          label="Custom HTML"
          multiline
        />
      </FormSection>
    </FormSections>
  );
}
