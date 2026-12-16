import { useState } from "react";
import { useRecordContext } from "ra-core";
import { DataTable } from "@/components/admin";
import { CreateButton } from "@/components/admin/create-button";
import { Badge } from "@/components/ui/badge";
import { InviteDeveloperButton } from "./developer-access/invite-dialog";
import { AppInvitesCard } from "./developer-access/app-invites";
import { isInvitedClient } from "./developer-access/developer-access-tab";
import { AppWindow } from "lucide-react";
import { List } from "@/components/admin/list";
import { DateTimeField } from "@/components/DateTime";
import { IdField } from "@/components/IdField";
import { ExportMenu } from "@/components/ExportMenu";
import { SelectInput } from "@/components/admin";

function InvitedBadge() {
  const record = useRecordContext();
  return isInvitedClient(record) ? (
    <Badge variant="secondary">Invited</Badge>
  ) : null;
}

const filters = [
  <SelectInput
    key="app_type"
    source="app_type"
    label="Type"
    choices={[
      { id: "regular_web", name: "Regular web app" },
      { id: "spa", name: "Single page app" },
      { id: "native", name: "Native app" },
      { id: "non_interactive", name: "Machine to machine" },
    ]}
  />,
];

export function ClientList() {
  // Bumped when an invite is created so the invites card reloads.
  const [invitesKey, setInvitesKey] = useState(0);

  return (
    <>
      <List
        filters={filters}
        emptyState={{
          icon: AppWindow,
          description:
            "An application is anything that signs users in or calls your APIs: a web app, a mobile app or a backend service.",
        }}
        actions={
          <div className="flex items-center gap-2">
            <CreateButton />
            <InviteDeveloperButton
              onInvited={() => setInvitesKey((key) => key + 1)}
            />
            <ExportMenu />
          </div>
        }
      >
        <DataTable rowClick="edit">
          <DataTable.Col source="id">
            <IdField source="id" />
          </DataTable.Col>
          <DataTable.Col source="name" cellClassName="font-medium" />
          <DataTable.Col label="">
            <InvitedBadge />
          </DataTable.Col>
          <DataTable.Col source="created_at">
            <DateTimeField source="created_at" />
          </DataTable.Col>
          <DataTable.Col source="updated_at">
            <DateTimeField source="updated_at" />
          </DataTable.Col>
        </DataTable>
      </List>
      <AppInvitesCard refreshKey={invitesKey} />
    </>
  );
}
