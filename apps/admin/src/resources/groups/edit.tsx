import { useRecordContext } from "ra-core";
import { Edit, SimpleForm } from "@/components/admin";
import { Badge } from "@/components/ui/badge";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UrlTabs } from "@/components/ui/url-tabs";
import { RawJsonTab } from "@/common/RawJsonTab";
import { DetailsTab } from "./tabs/details-tab";
import { MembersTab } from "./tabs/members-tab";
import { NestingTab } from "./tabs/nesting-tab";
import { RolesTab } from "./tabs/roles-tab";
import { GROUP_TYPE_LABELS, GroupRecord } from "./types";

function GroupEditTitle() {
  const record = useRecordContext<GroupRecord>();
  if (!record) return null;
  return (
    <span className="flex flex-wrap items-center gap-3">
      <span className="[overflow-wrap:anywhere]">{record.name}</span>
      <Badge variant="secondary">
        {GROUP_TYPE_LABELS[record.type] ?? record.type}
      </Badge>
    </span>
  );
}

export function GroupEdit() {
  return (
    <Edit mutationMode="pessimistic" title={<GroupEditTitle />}>
      <SimpleForm className="max-w-none">
        <UrlTabs defaultValue="details" className="w-full">
          <TabsList>
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="members">Members</TabsTrigger>
            <TabsTrigger value="roles">Roles</TabsTrigger>
            <TabsTrigger value="nesting">Nesting</TabsTrigger>
            <TabsTrigger value="raw">Raw JSON</TabsTrigger>
          </TabsList>
          <TabsContent value="details" className="mt-4">
            <DetailsTab />
          </TabsContent>
          <TabsContent value="members" className="mt-4">
            <MembersTab />
          </TabsContent>
          <TabsContent value="roles" className="mt-4">
            <RolesTab />
          </TabsContent>
          <TabsContent value="nesting" className="mt-4">
            <NestingTab />
          </TabsContent>
          <TabsContent value="raw" className="mt-4">
            <RawJsonTab />
          </TabsContent>
        </UrlTabs>
      </SimpleForm>
    </Edit>
  );
}
