import { useRecordContext } from "ra-core";
import { BooleanInput, NumberInput, TextInput } from "@/components/admin";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";
import { Notice } from "@/components/Notice";
import { SecretInput } from "@/common/SecretInput";

export function DetailsTab() {
  const record = useRecordContext<{
    id?: string;
    is_system?: boolean;
    signing_secret?: string;
  }>();
  const isSystem = !!record?.is_system;

  return (
    <div className="flex flex-col gap-4">
      {isSystem && (
        <Notice>
          This Resource Server represents a system entity. Most fields cannot be
          modified or deleted, but you can still configure token lifetime and
          authorize applications to consume this resource server.
        </Notice>
      )}

      <FormSections>
        <FormSection title="API">
          <FieldPair>
            <TextInput source="name" disabled={isSystem} />
            <TextInput
              source="identifier"
              disabled={isSystem}
              helperText="The audience applications ask tokens for. Unique in the tenant."
            />
          </FieldPair>
          <BooleanInput
            source="metadata.sync"
            label="Sync to child tenants"
            helperText="When off, this API stays on the control plane and is not copied to child tenants."
            disabled={isSystem}
          />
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
              helperText="In seconds, for browser-based (SPA) clients. 7200 is 2 hours."
            />
          </FieldPair>
          <TextInput
            source="signing_alg"
            defaultValue="RS256"
            className="max-w-48"
            disabled={isSystem}
          />
          {record?.signing_secret ? (
            <SecretInput source="signing_secret" readOnly />
          ) : null}
          <BooleanInput
            source="signing_alg_values_supported"
            defaultValue={true}
            disabled={isSystem}
          />
          <BooleanInput
            source="allow_offline_access"
            defaultValue={true}
            disabled={isSystem}
          />
          <BooleanInput
            source="skip_consent_for_verifiable_first_party_clients"
            defaultValue={true}
            disabled={isSystem}
          />
        </FormSection>
      </FormSections>
    </div>
  );
}
