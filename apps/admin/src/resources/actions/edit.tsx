import { useRef } from "react";
import type { RaRecord } from "ra-core";
import { SimpleForm } from "@/components/SimpleForm";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UrlTabs } from "@/components/ui/url-tabs";
import { InheritedDeleteButton } from "@/components/inheritance/InheritedDeleteButton";
import { InheritedFieldset } from "@/components/inheritance/InheritedFieldset";
import { PublishingFields } from "@/components/inheritance/PublishingFields";
import { DetailsTab } from "./tabs/details-tab";
import { TestTab } from "./tabs/test-tab";
import { VersionsTab } from "./tabs/versions-tab";
import { RawJsonTab } from "@/common/RawJsonTab";
import { useTenantId } from "@/TenantContext";
import { verifyActionBeforeSave } from "./api";
import {
  fromActionFormValues,
  toActionFormValues,
  type ActionRecord,
} from "./formMapping";
import { Edit } from "@/components/ResourcePage";
import { DeployButton } from "./tabs/details-tab";

export function ActionEdit() {
  const tenantId = useTenantId() ?? "";
  // Per-mount sentinel that a user cannot reproduce as a real secret value, so
  // unchanged-secret detection in `transform` only matches values we ourselves
  // wrote in `select`.
  const sentinelRef = useRef<string>("");
  if (!sentinelRef.current) {
    sentinelRef.current = `__authhero_unchanged_secret_${crypto.randomUUID()}__`;
  }
  const sentinel = sentinelRef.current;

  return (
    <Edit
      wide
      actions={
        <div className="flex justify-end items-center gap-2">
          <DeployButton />
          <InheritedDeleteButton />
        </div>
      }
      queryOptions={{
        // `select` has to hand back a record with an id, and `ActionRecord`
        // models the looser form-values shape where every field is optional,
        // so carry the fetched id through explicitly.
        select: (data: RaRecord) => ({
          ...toActionFormValues(data, sentinel),
          id: data.id,
        }),
      }}
      transform={(data: ActionRecord) =>
        verifyActionBeforeSave(fromActionFormValues(data, sentinel), tenantId)
      }
    >
      <SimpleForm>
        <UrlTabs defaultValue="details" className="w-full">
          <TabsList>
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="test">Test</TabsTrigger>
            <TabsTrigger value="versions">Versions</TabsTrigger>
            <TabsTrigger value="raw">Raw JSON</TabsTrigger>
          </TabsList>
          <TabsContent value="details" className="mt-4">
            <InheritedFieldset>
              <DetailsTab />
              <PublishingFields />
            </InheritedFieldset>
          </TabsContent>
          <TabsContent value="test" className="mt-4">
            <TestTab />
          </TabsContent>
          <TabsContent value="versions" className="mt-4">
            <VersionsTab />
          </TabsContent>
          <TabsContent value="raw" className="mt-4">
            <RawJsonTab />
          </TabsContent>
        </UrlTabs>
      </SimpleForm>
    </Edit>
  );
}
