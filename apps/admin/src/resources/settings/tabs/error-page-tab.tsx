import { BooleanInput, TextInput } from "@/components/admin";
import { FormSection, FormSections } from "@/components/FormSection";
import { validateUrl } from "../validators";

export function ErrorPageTab() {
  return (
    <FormSections>
      <FormSection
        title="Error page"
        description="Shown when an error cannot be sent back to the application. Point to your own page, or give the HTML to show."
      >
        <TextInput
          source="error_page.url"
          placeholder="https://example.com/error"
          label="Error page URL"
          validate={validateUrl}
        />
        <TextInput source="error_page.html" label="Error page HTML" multiline />
        <BooleanInput source="error_page.show_log_link" label="Show log link" />
      </FormSection>
    </FormSections>
  );
}
