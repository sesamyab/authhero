import { TextArrayInput } from "@/components/admin";
import { FormSection, FormSections } from "@/components/FormSection";
import { eachItem, validateLocale } from "../validators";

export function LocalizationTab() {
  return (
    <FormSections>
      <FormSection title="Languages">
        <TextArrayInput
          source="enabled_locales"
          label="Enabled locales"
          placeholder="Type a language tag, e.g. en, sv or pt-BR, and press Enter"
          helperText="Languages the login pages are offered in. The first is the default."
          validate={eachItem(validateLocale)}
        />
      </FormSection>
    </FormSections>
  );
}
