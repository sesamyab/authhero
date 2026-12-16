import { DataTable } from "@/components/admin";
import { Shield } from "lucide-react";
import { List } from "@/components/admin/list";
import { DateTimeField } from "@/components/DateTime";
import { IdField } from "@/components/IdField";

export function RoleList() {
  return (
    <List
      emptyState={{
        icon: Shield,
        description:
          "Roles bundle API permissions so you can grant them to users, groups and organization members.",
      }}
      sort={{ field: "name", order: "ASC" }}
    >
      <DataTable rowClick="edit">
        <DataTable.Col source="id">
          <IdField source="id" />
        </DataTable.Col>
        <DataTable.Col source="name" cellClassName="font-medium" />
        <DataTable.Col source="description" />
        <DataTable.Col source="created_at">
          <DateTimeField source="created_at" />
        </DataTable.Col>
      </DataTable>
    </List>
  );
}
