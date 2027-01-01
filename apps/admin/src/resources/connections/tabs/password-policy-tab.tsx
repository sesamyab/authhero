import {
  BooleanInput,
  SelectInput,
  NumberInput,
  TextArrayInput,
} from "@/components/admin";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";
import { useWatch } from "react-hook-form";

function PasswordHistorySize() {
  const enabled = useWatch({ name: "options.password_history.enable" });
  if (!enabled) return null;
  return (
    <NumberInput
      source="options.password_history.size"
      label="Password history size"
      placeholder="5 (default)"
      helperText="How many previous passwords a new one may not repeat."
      min={1}
    />
  );
}

function PasswordDictionary() {
  const enabled = useWatch({ name: "options.password_dictionary.enable" });
  if (!enabled) return null;
  return (
    <TextArrayInput
      source="options.password_dictionary.dictionary"
      label="Custom password dictionary"
      placeholder="Type a word and press Enter"
      helperText="Passwords containing any of these words are refused."
    />
  );
}

export function PasswordPolicyTab() {
  return (
    <FormSections>
      <FormSection
        title="Strength"
        description="What a new password must contain. Without any policy set, Good with at least 8 characters applies."
      >
        <FieldPair>
          <SelectInput
            source="options.passwordPolicy"
            label="Password policy"
            choices={[
              { id: "none", name: "None" },
              { id: "low", name: "Low" },
              { id: "fair", name: "Fair" },
              { id: "good", name: "Good" },
              { id: "excellent", name: "Excellent" },
            ]}
          />
          <NumberInput
            source="options.password_complexity_options.min_length"
            label="Minimum password length"
            min={1}
          />
        </FieldPair>
      </FormSection>

      <FormSection
        title="Restrictions"
        description="Passwords that are refused even when strong enough."
      >
        <BooleanInput
          source="options.password_history.enable"
          label="Enable password history"
          helperText="Refuse a user's recent passwords."
        />
        <PasswordHistorySize />
        <BooleanInput
          source="options.password_no_personal_info.enable"
          label="No personal info in passwords"
          helperText="Refuse a password that contains the user's name, username or the part of the email before the @."
        />
        <BooleanInput
          source="options.password_dictionary.enable"
          label="Enable password dictionary"
          helperText="Refuse passwords that contain any of the words below."
        />
        <PasswordDictionary />
      </FormSection>
    </FormSections>
  );
}
