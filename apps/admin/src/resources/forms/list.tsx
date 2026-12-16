import { DataTable } from "@/components/admin";
import { FileText } from "lucide-react";
import { List } from "@/components/admin/list";
import { DateTimeField } from "@/components/DateTime";
import { IdField } from "@/components/IdField";
import { BadgeField } from "@/components/BadgeField";

export function FormsList() {
  return (
    <List
      emptyState={{
        icon: FileText,
        description:
          "Forms add steps to the login flow, such as collecting extra profile data.",
      }}
    >
      <DataTable rowClick="edit">
        <DataTable.Col source="id">
          <IdField source="id" />
        </DataTable.Col>
        <DataTable.Col source="name" cellClassName="font-medium" />
        <DataTable.Col source="type">
          <BadgeField source="type" />
        </DataTable.Col>
        <DataTable.Col source="created_at">
          <DateTimeField source="created_at" />
        </DataTable.Col>
        <DataTable.Col source="updated_at">
          <DateTimeField source="updated_at" />
        </DataTable.Col>
      </DataTable>
    </List>
  );
}
