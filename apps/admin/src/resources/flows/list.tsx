import { DataTable } from "@/components/admin";
import { Workflow } from "lucide-react";
import { List } from "@/components/admin/list";
import { DateTimeField } from "@/components/DateTime";
import { IdField } from "@/components/IdField";

export function FlowsList() {
  return (
    <List
      emptyState={{
        icon: Workflow,
        description:
          "Flows run a sequence of steps, such as updating a user or calling an API, from a form.",
      }}
    >
      <DataTable rowClick="edit">
        <DataTable.Col source="id">
          <IdField source="id" />
        </DataTable.Col>
        <DataTable.Col source="name" cellClassName="font-medium" />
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
