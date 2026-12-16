import { DataTable, SearchInput } from "@/components/admin";
import { useRecordContext } from "ra-core";
import { Badge } from "@/components/ui/badge";
import { GROUP_TYPE_LABELS, GroupRecord } from "./types";
import { Users } from "lucide-react";
import { List } from "@/components/admin/list";
import { DateTimeField } from "@/components/DateTime";
import { IdField } from "@/components/IdField";

const filters = [<SearchInput key="q" source="q" alwaysOn />];

function GroupTypeField() {
  const record = useRecordContext<GroupRecord>();
  if (!record) return null;
  return (
    <Badge variant="secondary">
      {GROUP_TYPE_LABELS[record.type] ?? record.type}
    </Badge>
  );
}

export function GroupList() {
  return (
    <List
      emptyState={{
        icon: Users,
        description: "Groups let you grant roles to many users at once.",
      }}
      filters={filters}
      sort={{ field: "name", order: "ASC" }}
    >
      {/* GET /groups always returns name order, so the columns offer no sort. */}
      <DataTable rowClick="edit">
        <DataTable.Col source="id" disableSort>
          <IdField source="id" />
        </DataTable.Col>
        <DataTable.Col source="name" disableSort cellClassName="font-medium" />
        <DataTable.Col label="Type">
          <GroupTypeField />
        </DataTable.Col>
        <DataTable.Col source="connection_id" label="Connection" disableSort />
        <DataTable.Col source="description" disableSort />
        <DataTable.Col source="created_at" disableSort>
          <DateTimeField source="created_at" />
        </DataTable.Col>
      </DataTable>
    </List>
  );
}
