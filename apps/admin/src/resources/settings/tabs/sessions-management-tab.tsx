import { BooleanInput } from "@/components/admin";
import { FormSection, FormSections } from "@/components/FormSection";

export function SessionsManagementTab() {
  return (
    <FormSections>
      <FormSection title="Logout">
        <BooleanInput
          source="sessions.oidc_logout_prompt_enabled"
          label="RP-Initiated logout end-user confirmation"
          helperText="Ask “Are you sure you want to log out?” when an application sends the user to end_session_endpoint. When off, users are logged out at once."
          defaultValue={true}
        />
      </FormSection>
    </FormSections>
  );
}
