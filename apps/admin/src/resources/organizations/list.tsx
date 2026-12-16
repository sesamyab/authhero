import { DataTable } from "@/components/admin";
import { Building2 } from "lucide-react";
import { List } from "@/components/admin/list";
import { DateTimeField } from "@/components/DateTime";
import { IdField } from "@/components/IdField";

export function OrganizationList() {
  return (
    <List
      emptyState={{
        icon: Building2,
        description:
          "Organizations group users from one customer or team, with their own members, roles and login options.",
      }}
    >
      <DataTable rowClick="edit">
        <DataTable.Col source="id">
          <IdField source="id" />
        </DataTable.Col>
        <DataTable.Col source="name" cellClassName="font-medium" />
        <DataTable.Col source="display_name" />
        <DataTable.Col source="description" />
        <DataTable.Col source="created_at">
          <DateTimeField source="created_at" />
        </DataTable.Col>
      </DataTable>
    </List>
  );
}
