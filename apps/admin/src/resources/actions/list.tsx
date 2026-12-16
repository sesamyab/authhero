import { DataTable } from "@/components/admin";
import { useRecordContext } from "ra-core";
import { Badge } from "@/components/ui/badge";
import { InheritedBadge } from "@/components/inheritance/InheritedBadge";

import { getTriggerName } from "../hooks/hookConstants";
import { Code } from "lucide-react";
import { List } from "@/components/admin/list";
import { DateTimeField } from "@/components/DateTime";
import { BadgeField } from "@/components/BadgeField";
import { SelectInput } from "@/components/admin";
import { ACTION_TRIGGER_CHOICES } from "./formMapping";

function TriggersCell() {
  const record = useRecordContext<{
    supported_triggers?: Array<{ id?: string }>;
  }>();
  if (!record?.supported_triggers?.length) return <>—</>;
  return (
    <>{record.supported_triggers.map((t) => getTriggerName(t.id)).join(", ")}</>
  );
}

function SourceCell() {
  const record = useRecordContext<{ is_system?: boolean; inherit?: boolean }>();
  if (!record) return null;
  if (record.is_system) return <Badge variant="outline">system</Badge>;
  if (record.inherit) return <Badge variant="secondary">inherited</Badge>;
  return <InheritedBadge />;
}

const filters = [
  <SelectInput
    key="supported_triggers"
    source="supported_triggers"
    label="Trigger"
    choices={ACTION_TRIGGER_CHOICES}
  />,
  <SelectInput
    key="status"
    source="status"
    label="Status"
    choices={[
      { id: "built", name: "Built" },
      { id: "draft", name: "Draft" },
    ]}
  />,
];

export function ActionList() {
  return (
    <List
      filters={filters}
      emptyState={{
        icon: Code,
        description:
          "Actions run your code at points in the login flow, such as after a user signs in.",
      }}
    >
      <DataTable rowClick="edit">
        <DataTable.Col source="name" cellClassName="font-medium" />
        <DataTable.Col label="Triggers">
          <TriggersCell />
        </DataTable.Col>
        <DataTable.Col label="Source">
          <SourceCell />
        </DataTable.Col>
        <DataTable.Col source="status">
          <BadgeField source="status" status />
        </DataTable.Col>
        <DataTable.Col source="runtime">
          <BadgeField source="runtime" />
        </DataTable.Col>
        <DataTable.Col source="updated_at">
          <DateTimeField source="updated_at" />
        </DataTable.Col>
      </DataTable>
    </List>
  );
}
