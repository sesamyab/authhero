import { SimpleForm } from "@/components/SimpleForm";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UrlTabs } from "@/components/ui/url-tabs";
import { transformForUpdate } from "@/components/custom-domains/domainMetadataUtils";
import { CertificateTab } from "./tabs/certificate-tab";
import { DetailsTab } from "./tabs/details-tab";
import { ProxyTab } from "./tabs/proxy-tab";
import { RawJsonTab } from "@/common/RawJsonTab";
import { Edit } from "@/components/ResourcePage";
import { BadgeField } from "@/components/BadgeField";

export function DomainEdit() {
  return (
    <Edit
      meta={{
        idSource: "custom_domain_id",
        badges: <BadgeField source="status" status />,
      }}
      transform={transformForUpdate}
    >
      <SimpleForm>
        <UrlTabs defaultValue="details" className="w-full">
          <TabsList>
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="certificate">Certificate</TabsTrigger>
            <TabsTrigger value="proxy">Proxy</TabsTrigger>
            <TabsTrigger value="raw">Raw JSON</TabsTrigger>
          </TabsList>
          <TabsContent value="details" className="mt-4">
            <DetailsTab />
          </TabsContent>
          <TabsContent value="certificate" className="mt-4">
            <CertificateTab />
          </TabsContent>
          <TabsContent value="proxy" className="mt-4">
            <ProxyTab />
          </TabsContent>
          <TabsContent value="raw" className="mt-4">
            <RawJsonTab />
          </TabsContent>
        </UrlTabs>
      </SimpleForm>
    </Edit>
  );
}
