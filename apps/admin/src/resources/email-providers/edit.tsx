import {
  Edit,
  SimpleForm,
  TextInput,
  SelectInput,
  BooleanInput,
  NumberInput,
} from "@/components/admin";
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

function ProviderCredentials() {
  const provider = useWatch({ name: "name" });

  if (provider === "mailgun") {
    return (
      <>
        <SecretInput source="credentials.api_key" label="API Key" />
        <TextInput source="credentials.domain" label="Domain" />
        <SelectInput
          source="credentials.region"
          label="Region"
          choices={[
            { id: "us", name: "US" },
            { id: "eu", name: "EU" },
          ]}
        />
      </>
    );
  }
  if (provider === "sendgrid" || provider === "mandrill") {
    return <SecretInput source="credentials.api_key" label="API Key" />;
  }
  if (provider === "sparkpost") {
    return (
      <>
        <SecretInput source="credentials.api_key" label="API Key" />
        <SelectInput
          source="credentials.region"
          label="Region"
          choices={[
            { id: "us", name: "US" },
            { id: "eu", name: "EU" },
          ]}
        />
      </>
    );
  }
  if (provider === "ses") {
    return (
      <>
        <TextInput source="credentials.accessKeyId" label="Access Key ID" />
        <SecretInput
          source="credentials.secretAccessKey"
          label="Secret Access Key"
        />
        <TextInput source="credentials.region" label="Region" />
      </>
    );
  }
  if (provider === "smtp") {
    return (
      <>
        <TextInput source="credentials.smtp_host" label="SMTP Host" />
        <NumberInput source="credentials.smtp_port" label="SMTP Port" />
        <TextInput source="credentials.smtp_user" label="SMTP User" />
        <SecretInput source="credentials.smtp_pass" label="SMTP Password" />
      </>
    );
  }
  if (provider === "azure_cs") {
    return (
      <>
        <TextInput source="credentials.tenantId" label="Tenant ID" />
        <TextInput source="credentials.clientId" label="Client ID" />
        <SecretInput source="credentials.clientSecret" label="Client Secret" />
        <TextInput
          source="credentials.connectionString"
          label="Connection String"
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
  if (!provider) return null;
  return (
    <>
      <CustomProviderNotice
        triggerId="custom-email-provider"
        requireAction={provider === "custom"}
      />
      <BooleanInput source="enabled" defaultValue={true} />
      <TextInput source="default_from_address" label="Default From address" />
      <ProviderCredentials />
    </>
  );
}

function ProviderSelect() {
  const record = useRecordContext<{ name?: string }>();
  return (
    <SelectInput
      source="name"
      label="Provider"
      choices={getProviderChoices(record?.name)}
    />
  );
}

export function EmailProvidersEdit() {
  return (
    <Edit
      mutationMode="pessimistic"
      redirect={false}
      title="Email Provider"
      transform={transformEmailProvider}
    >
      <SimpleForm className="max-w-none">
        <UrlTabs defaultValue="details" className="w-full">
          <TabsList>
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="raw">Raw JSON</TabsTrigger>
          </TabsList>
          <TabsContent value="details" className="mt-4">
            <ProviderSelect />
            <ProviderFields />
          </TabsContent>
          <TabsContent value="raw" className="mt-4">
            <RawJsonTab />
          </TabsContent>
        </UrlTabs>
      </SimpleForm>
    </Edit>
  );
}
