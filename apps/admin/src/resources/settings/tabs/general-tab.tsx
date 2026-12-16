import { useGetList } from "ra-core";
import {
  AutocompleteInput,
  TextArrayInput,
  TextInput,
} from "@/components/admin";
import { validateEmail, validateUrl } from "../validators";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";

/**
 * Picks from the list of applications rather than through a ReferenceInput:
 * that resolves the current value with getMany, which the clients endpoint
 * does not support.
 */
function DefaultClientInput() {
  const { data: clients = [], isPending } = useGetList("clients", {
    pagination: { page: 1, perPage: 500 },
    sort: { field: "name", order: "ASC" },
  });
  return (
    <AutocompleteInput
      source="default_client_id"
      placeholder="First application (default)"
      label="Default application"
      choices={clients}
      optionText="name"
      isPending={isPending}
      helperText="Used for tenant-level flows that are not started by an application."
    />
  );
}

export function GeneralTab() {
  return (
    <FormSections>
      <FormSection title="Tenant">
        <FieldPair>
          <TextInput source="friendly_name" label="Friendly name" />
          <TextInput
            source="picture_url"
            placeholder="https://example.com/logo.png"
            label="Picture URL"
            validate={validateUrl}
          />
        </FieldPair>
        <TextInput
          source="audience"
          label="Audience"
          disabled
          helperText="Identifies this tenant in service tokens. Set when the tenant is created and can't be changed here."
        />
      </FormSection>

      <FormSection
        title="Support"
        description="Where users can get help. The support URL is linked from emails."
      >
        <FieldPair>
          <TextInput
            source="support_email"
            placeholder="support@example.com"
            label="Support email"
            validate={validateEmail}
          />
          <TextInput
            source="support_url"
            placeholder="https://example.com/support"
            label="Support URL"
            validate={validateUrl}
          />
        </FieldPair>
      </FormSection>

      <FormSection
        title="Email sender"
        description="Who outgoing email comes from, unless the email provider sets its own."
      >
        <FieldPair>
          <TextInput
            source="sender_email"
            placeholder="noreply@example.com"
            label="Sender email"
            validate={validateEmail}
          />
          <TextInput
            source="sender_name"
            placeholder="Same as the friendly name"
            label="Sender name"
          />
        </FieldPair>
      </FormSection>

      <FormSection
        title="Defaults"
        description="Used when a request or an application does not say otherwise."
      >
        <DefaultClientInput />
        <FieldPair>
          <TextInput source="default_audience" label="Default audience" />
          <TextInput
            source="default_organization"
            label="Default organization"
          />
        </FieldPair>
        <TextInput source="default_directory" label="Default directory" />
        <TextInput
          source="default_redirection_uri"
          placeholder="https://example.com"
          label="Default redirection URI"
          validate={validateUrl}
          helperText="Where the login page sends users when it has no application to return to."
        />
        <TextArrayInput
          source="allowed_logout_urls"
          label="Allowed logout URLs"
          helperText="Where users may be sent after logging out when no application is given."
        />
      </FormSection>
    </FormSections>
  );
}
