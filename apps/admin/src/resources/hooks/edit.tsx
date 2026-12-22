import { useCreatePath } from "ra-core";
import { Link } from "react-router-dom";
import { SimpleForm } from "@/components/SimpleForm";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UrlTabs } from "@/components/ui/url-tabs";
import { InheritedDeleteButton } from "@/components/inheritance/InheritedDeleteButton";
import { InheritedFieldset } from "@/components/inheritance/InheritedFieldset";
import { PublishingFields } from "@/components/inheritance/PublishingFields";
import { DetailsTab } from "./tabs/details-tab";
import { RawJsonTab } from "@/common/RawJsonTab";
import { Edit } from "@/components/ResourcePage";
import { withoutStaleInheritable } from "@/lib/hookScope";
import { TryHookButton } from "./try-hook-button";

export function HookEdit() {
  const createPath = useCreatePath();
  const triggersPath = createPath({
    resource: "action-triggers",
    type: "list",
  });
  return (
    <Edit
      title="Edit trigger binding"
      transform={withoutStaleInheritable}
      redirect={triggersPath}
      disableBreadcrumb
      actions={
        <div className="flex justify-end items-center gap-2">
          <TryHookButton />
          <InheritedDeleteButton />
        </div>
      }
    >
      <Link to={triggersPath} className="text-sm text-primary underline">
        Back to Triggers
      </Link>
      <SimpleForm>
        <UrlTabs defaultValue="details" className="w-full">
          <TabsList>
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="raw">Raw JSON</TabsTrigger>
          </TabsList>
          <TabsContent value="details" className="mt-4">
            <InheritedFieldset>
              <DetailsTab />
              <PublishingFields />
            </InheritedFieldset>
          </TabsContent>
          <TabsContent value="raw" className="mt-4">
            <RawJsonTab />
          </TabsContent>
        </UrlTabs>
      </SimpleForm>
    </Edit>
  );
}
