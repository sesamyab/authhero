import { BooleanInput, SelectInput } from "@/components/admin";
import { useWatch } from "react-hook-form";
import { FormSection, FormSections } from "@/components/FormSection";

function PasskeyOptions() {
  const passkeyEnabled = useWatch({
    name: "options.authentication_methods.passkey.enabled",
  });
  if (!passkeyEnabled) return null;
  return (
    <>
      <SelectInput
        source="options.passkey_options.challenge_ui"
        label="Challenge UI"
        helperText="How browsers present the passkey challenge"
        defaultValue="both"
        choices={[
          { id: "both", name: "Both" },
          { id: "autofill", name: "Autofill" },
          { id: "button", name: "Button" },
        ]}
      />
      <BooleanInput
        source="options.passkey_options.progressive_enrollment_enabled"
        label="Progressive enrollment"
        helperText="Prompt existing users to enroll a passkey on login"
      />
      <BooleanInput
        source="options.passkey_options.local_enrollment_enabled"
        label="Local enrollment"
        helperText="Allow users to enroll a passkey from their profile"
      />
    </>
  );
}

export function AuthenticationMethodsTab() {
  return (
    <FormSections>
      <FormSection title="Password">
        <BooleanInput
          source="options.authentication_methods.password.enabled"
          label="Enable password authentication"
          defaultValue={true}
        />
      </FormSection>
      <FormSection title="Passkey">
        <BooleanInput
          source="options.authentication_methods.passkey.enabled"
          label="Enable passkey authentication"
        />
        <PasskeyOptions />
      </FormSection>
    </FormSections>
  );
}
