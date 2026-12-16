import { useRecordContext } from "ra-core";
import { SimpleForm } from "@/components/SimpleForm";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UrlTabs } from "@/components/ui/url-tabs";
import { DetailsTab } from "./tabs/details-tab";
import { SessionsTab } from "./tabs/sessions-tab";
import { RefreshTokensTab } from "./tabs/refresh-tokens-tab";
import { GrantsTab } from "./tabs/grants-tab";
import { LogsTab } from "./tabs/logs-tab";
import { PermissionsTab } from "./tabs/permissions-tab";
import { RolesTab } from "./tabs/roles-tab";
import { OrganizationsTab } from "./tabs/organizations-tab";
import { MfaTab } from "./tabs/mfa-tab";
import { GroupsTab } from "./tabs/groups-tab";
import { EffectiveAccessTab } from "./tabs/effective-access-tab";
import { RawJsonTab } from "@/common/RawJsonTab";
import { Edit, RecordHeading } from "@/components/ResourcePage";
import { userDisplayName } from "@/utils/recordDisplayName";
import { StatusBadge } from "@/components/StatusBadge";

interface UserHeaderRecord {
  user_id?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  username?: string;
  phone_number?: string;
  picture?: string;
  blocked?: boolean;
}

function UserEditTitle() {
  const record = useRecordContext<UserHeaderRecord>();
  if (!record) return null;
  // The same name as the breadcrumb.
  const heading = userDisplayName(record);
  return (
    <span className="flex min-w-0 max-w-full items-center gap-4">
      <Avatar className="size-10 shrink-0 text-base">
        <AvatarImage src={record.picture} alt="" />
        <AvatarFallback className="bg-brand font-bold text-brand-foreground">
          {heading.charAt(0).toUpperCase() || "?"}
        </AvatarFallback>
      </Avatar>
      <RecordHeading
        badges={
          record.email_verified || record.blocked ? (
            <>
              {record.email_verified && (
                <StatusBadge tone="success">Verified</StatusBadge>
              )}
              {record.blocked && (
                <StatusBadge tone="danger">Blocked</StatusBadge>
              )}
            </>
          ) : undefined
        }
      >
        {heading}
      </RecordHeading>
    </span>
  );
}

/** The user's email on the line under the title, when the title is their name. */
function UserEmail() {
  const record = useRecordContext<UserHeaderRecord>();
  if (!record?.email || record.email === record.name) return null;
  return <>{record.email}</>;
}

export function UserEdit() {
  return (
    <Edit
      meta={{
        idSource: "user_id",
        idLabel: "User ID",
        subtitle: <UserEmail />,
      }}
      title={<UserEditTitle />}
    >
      <SimpleForm>
        <UrlTabs defaultValue="details" className="w-full">
          <TabsList>
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="sessions">Sessions</TabsTrigger>
            <TabsTrigger value="refresh-tokens">Refresh tokens</TabsTrigger>
            <TabsTrigger value="grants">Grants</TabsTrigger>
            <TabsTrigger value="logs">Logs</TabsTrigger>
            <TabsTrigger value="permissions">Permissions</TabsTrigger>
            <TabsTrigger value="roles">Roles</TabsTrigger>
            <TabsTrigger value="groups">Groups</TabsTrigger>
            <TabsTrigger value="effective-access">Effective access</TabsTrigger>
            <TabsTrigger value="organizations">Organizations</TabsTrigger>
            <TabsTrigger value="mfa">MFA</TabsTrigger>
            <TabsTrigger value="raw">Raw JSON</TabsTrigger>
          </TabsList>
          <TabsContent value="details" className="mt-4">
            <DetailsTab />
          </TabsContent>
          <TabsContent value="sessions" className="mt-4">
            <SessionsTab />
          </TabsContent>
          <TabsContent value="refresh-tokens" className="mt-4">
            <RefreshTokensTab />
          </TabsContent>
          <TabsContent value="grants" className="mt-4">
            <GrantsTab />
          </TabsContent>
          <TabsContent value="logs" className="mt-4">
            <LogsTab />
          </TabsContent>
          <TabsContent value="permissions" className="mt-4">
            <PermissionsTab />
          </TabsContent>
          <TabsContent value="roles" className="mt-4">
            <RolesTab />
          </TabsContent>
          <TabsContent value="groups" className="mt-4">
            <GroupsTab />
          </TabsContent>
          <TabsContent value="effective-access" className="mt-4">
            <EffectiveAccessTab />
          </TabsContent>
          <TabsContent value="organizations" className="mt-4">
            <OrganizationsTab />
          </TabsContent>
          <TabsContent value="mfa" className="mt-4">
            <MfaTab />
          </TabsContent>
          <TabsContent value="raw" className="mt-4">
            <RawJsonTab />
          </TabsContent>
        </UrlTabs>
      </SimpleForm>
    </Edit>
  );
}
