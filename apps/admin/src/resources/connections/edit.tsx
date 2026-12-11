import { Edit, SimpleForm } from "@/components/admin";
import { InheritedDeleteButton } from "@/components/inheritance/InheritedDeleteButton";
import { useRecordContext } from "ra-core";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UrlTabs } from "@/components/ui/url-tabs";
import { isDatabaseConnectionStrategy } from "@/utils/Strategy";
import { InheritedFieldset } from "@/components/inheritance/InheritedFieldset";
import { PublishingFields } from "@/components/inheritance/PublishingFields";
import { DetailsTab } from "./tabs/details-tab";
import { AttributesTab } from "./tabs/attributes-tab";
import { AuthenticationMethodsTab } from "./tabs/authentication-methods-tab";
import { PasswordPolicyTab } from "./tabs/password-policy-tab";
import { ClientsTab } from "./tabs/clients-tab";
import { RawJsonTab } from "@/common/RawJsonTab";
import { TryConnectionButton } from "./try-connection-button";
import { stripNulls } from "./strip-nulls";
import {
  ProvisioningTab,
  hasProvisioningTab,
} from "./provisioning/provisioning-tab";

function ConnectionTabs() {
  const record = useRecordContext();
  const isDb = isDatabaseConnectionStrategy(record?.strategy);
  const hasProvisioning = hasProvisioningTab(record?.strategy);

  return (
    <UrlTabs defaultValue="details" className="w-full">
      <TabsList>
        <TabsTrigger value="details">Details</TabsTrigger>
        {isDb && <TabsTrigger value="attributes">Attributes</TabsTrigger>}
        {isDb && (
          <TabsTrigger value="auth-methods">Authentication Methods</TabsTrigger>
        )}
        {isDb && (
          <TabsTrigger value="password-policy">Password Policy</TabsTrigger>
        )}
        {hasProvisioning && (
          <TabsTrigger value="provisioning">Provisioning</TabsTrigger>
        )}
        <TabsTrigger value="clients">Clients</TabsTrigger>
        <TabsTrigger value="raw">Raw JSON</TabsTrigger>
      </TabsList>
      <TabsContent value="details" className="mt-4">
        <InheritedFieldset>
          <DetailsTab />
          <PublishingFields />
        </InheritedFieldset>
      </TabsContent>
      {isDb && (
        <TabsContent value="attributes" className="mt-4">
          <AttributesTab />
        </TabsContent>
      )}
      {isDb && (
        <TabsContent value="auth-methods" className="mt-4">
          <AuthenticationMethodsTab />
        </TabsContent>
      )}
      {isDb && (
        <TabsContent value="password-policy" className="mt-4">
          <PasswordPolicyTab />
        </TabsContent>
      )}
      {hasProvisioning && (
        <TabsContent value="provisioning" className="mt-4">
          <ProvisioningTab />
        </TabsContent>
      )}
      <TabsContent value="clients" className="mt-4">
        <ClientsTab />
      </TabsContent>
      <TabsContent value="raw" className="mt-4">
        <RawJsonTab />
      </TabsContent>
    </UrlTabs>
  );
}

export function ConnectionEdit() {
  return (
    <Edit
      mutationMode="pessimistic"
      transform={stripNulls as never}
      actions={
        <div className="flex justify-end items-center gap-2">
          <TryConnectionButton />
          <InheritedDeleteButton />
        </div>
      }
    >
      <SimpleForm className="max-w-none">
        <ConnectionTabs />
      </SimpleForm>
    </Edit>
  );
}
