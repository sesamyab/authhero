import { List, DataTable, SearchInput } from "@/components/admin";
import { useRecordContext } from "ra-core";
import { Badge } from "@/components/ui/badge";
import { GROUP_TYPE_LABELS, GroupRecord } from "./types";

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
    <List filters={filters} sort={{ field: "name", order: "ASC" }}>
      <DataTable rowClick="edit">
        <DataTable.Col source="name" />
        <DataTable.Col label="Type">
          <GroupTypeField />
        </DataTable.Col>
        <DataTable.Col source="connection_id" label="Connection" />
        <DataTable.Col source="description" />
        <DataTable.Col source="id" />
        <DataTable.Col source="created_at" />
      </DataTable>
    </List>
  );
}
