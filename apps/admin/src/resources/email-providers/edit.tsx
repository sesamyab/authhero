import {
  TextInput,
  SelectInput,
  BooleanInput,
  NumberInput,
} from "@/components/admin";
import { SimpleForm } from "@/components/SimpleForm";
import { FieldPair, FormSection, FormSections } from "@/components/FormSection";
import { useRecordContext } from "ra-core";
import { useWatch } from "react-hook-form";
import { SecretInput } from "@/common/SecretInput";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UrlTabs } from "@/components/ui/url-tabs";
import { RawJsonTab } from "@/common/RawJsonTab";
import { CustomProviderNotice } from "../hooks/custom-provider-notice";
import {
  getProviderChoices,
  isKnownProvider,
  transformEmailProvider,
} from "./providers";
import { EditDeleteActions } from "@/components/ConfirmDeleteButton";
import { SingletonEdit } from "@/components/ResourcePage";

function ProviderCredentials() {
  const provider = useWatch({ name: "name" });

  if (provider === "mailgun") {
    return (
      <>
        <SecretInput source="credentials.api_key" label="API key" />
        <FieldPair>
          <TextInput
            source="credentials.domain"
            label="Domain"
            placeholder="mg.example.com"
          />
          <SelectInput
            source="credentials.region"
            label="Region"
            choices={[
              { id: "us", name: "US" },
              { id: "eu", name: "EU" },
            ]}
          />
        </FieldPair>
      </>
    );
  }
  if (provider === "sendgrid" || provider === "mandrill") {
    return <SecretInput source="credentials.api_key" label="API key" />;
  }
  if (provider === "sparkpost") {
    return (
      <>
        <FieldPair>
          <SecretInput source="credentials.api_key" label="API key" />
          <SelectInput
            source="credentials.region"
            label="Region"
            choices={[
              { id: "us", name: "US" },
              { id: "eu", name: "EU" },
            ]}
          />
        </FieldPair>
      </>
    );
  }
  if (provider === "ses") {
    return (
      <>
        <FieldPair>
          <TextInput source="credentials.accessKeyId" label="Access key ID" />
          <SecretInput
            source="credentials.secretAccessKey"
            label="Secret access key"
          />
        </FieldPair>
        <TextInput
          source="credentials.region"
          label="Region"
          placeholder="eu-west-1"
        />
      </>
    );
  }
  if (provider === "smtp") {
    return (
      <>
        <FieldPair>
          <TextInput
            source="credentials.smtp_host"
            label="SMTP host"
            placeholder="smtp.example.com"
          />
          <NumberInput
            source="credentials.smtp_port"
            label="SMTP port"
            placeholder="587"
          />
        </FieldPair>
        <FieldPair>
          <TextInput source="credentials.smtp_user" label="SMTP user" />
          <SecretInput source="credentials.smtp_pass" label="SMTP password" />
        </FieldPair>
      </>
    );
  }
  if (provider === "azure_cs") {
    return (
      <>
        <FieldPair>
          <TextInput source="credentials.tenantId" label="Tenant ID" />
          <TextInput source="credentials.clientId" label="Client ID" />
        </FieldPair>
        <SecretInput source="credentials.clientSecret" label="Client secret" />
        <TextInput
          source="credentials.connectionString"
          label="Connection string"
        />
      </>
    );
  }
  if (provider === "cloudflare") {
    return (
      <p className="text-sm text-muted-foreground">
        Sends through the server&apos;s Cloudflare <code>send_email</code>{" "}
        binding (Cloudflare Email Service). The sender must be on a domain
        onboarded to Email Sending.
      </p>
    );
  }
  if (provider && provider !== "custom" && !isKnownProvider(provider)) {
    return (
      <p className="text-sm text-muted-foreground">
        authhero has no built-in sender for <code>{provider}</code>. The server
        hands it to its configured email service adapter, if one is set. Its
        stored credentials are kept as they are; see Raw JSON.
      </p>
    );
  }
  return null;
}

function ProviderFields() {
  const provider = useWatch({ name: "name" });
  return (
    <FormSections>
      <FormSection
        title="Provider"
        description="The service this tenant's email is sent through."
      >
        <ProviderSelect />
        {provider ? (
          <>
            <CustomProviderNotice
              triggerId="custom-email-provider"
              requireAction={provider === "custom"}
            />
            <BooleanInput source="enabled" defaultValue={true} />
            <TextInput
              source="default_from_address"
              label="Default From address"
              placeholder="noreply@example.com"
              helperText="Used when a template sets no from-address of its own."
            />
          </>
        ) : null}
      </FormSection>
      {provider && provider !== "custom" ? (
        <FormSection title="Credentials">
          <ProviderCredentials />
        </FormSection>
      ) : null}
    </FormSections>
  );
}

function ProviderSelect() {
  const record = useRecordContext<{ name?: string }>();
  return (
    <SelectInput
      source="name"
      label="Provider"
      emptyText="Choose a provider"
      choices={getProviderChoices(record?.name)}
    />
  );
}

export function EmailProvidersEdit() {
  return (
    <SingletonEdit
      title="Email provider"
      transform={transformEmailProvider}
      actions={
        <EditDeleteActions
          label="Remove provider"
          title="Remove the email provider?"
          content="Emails will no longer be sent until a provider is configured again."
        />
      }
    >
      <SimpleForm>
        <UrlTabs defaultValue="details" className="w-full">
          <TabsList>
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="raw">Raw JSON</TabsTrigger>
          </TabsList>
          <TabsContent value="details" className="mt-4">
            <ProviderFields />
          </TabsContent>
          <TabsContent value="raw" className="mt-4">
            <RawJsonTab />
          </TabsContent>
        </UrlTabs>
      </SimpleForm>
    </SingletonEdit>
  );
}
