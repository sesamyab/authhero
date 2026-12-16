import {
  Create,
  SimpleForm,
  TextInput,
  BooleanInput,
  NumberInput,
  ArrayInput,
  SimpleFormIterator,
} from "@/components/admin";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";
import { AddRowButton, RemoveRowButton } from "@/components/ArrayRowButtons";

export function ResourceServerCreate() {
  return (
    <Create>
      <SimpleForm>
        <FormSections>
          <FormSection title="API">
            <FieldPair>
              <TextInput source="name" required />
              <TextInput
                source="identifier"
                required
                placeholder="https://api.example.com"
                helperText="The audience applications ask tokens for. Unique in the tenant."
              />
            </FieldPair>
          </FormSection>

          <FormSection title="Access tokens">
            <FieldPair>
              <NumberInput
                source="token_lifetime"
                defaultValue={86400}
                helperText="In seconds. 86400 is 24 hours."
              />
              <NumberInput
                source="token_lifetime_for_web"
                defaultValue={7200}
                helperText="In seconds, for browser-based (SPA) clients."
              />
            </FieldPair>
            <FieldPair>
              <TextInput source="signing_alg" defaultValue="RS256" />
              <TextInput
                source="options.token_dialect"
                defaultValue="access_token_authz"
              />
            </FieldPair>
            <BooleanInput source="allow_offline_access" defaultValue={true} />
            <BooleanInput
              source="skip_consent_for_verifiable_first_party_clients"
              defaultValue={true}
            />
            <BooleanInput
              source="options.enforce_policies"
              defaultValue={true}
            />
          </FormSection>

          <FormSection
            title="Scopes"
            description="Permissions applications can ask for. More can be added later."
          >
            <ArrayInput source="scopes" label={false}>
              <SimpleFormIterator
                inline
                disableClear
                disableReordering
                addButton={<AddRowButton label="Add scope" />}
                removeButton={<RemoveRowButton label="Remove scope" />}
              >
                <TextInput source="value" label="Scope" required />
                <TextInput source="description" label="Description" />
              </SimpleFormIterator>
            </ArrayInput>
          </FormSection>
        </FormSections>
      </SimpleForm>
    </Create>
  );
}
