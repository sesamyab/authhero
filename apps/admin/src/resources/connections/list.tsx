import { DataTable } from "@/components/admin";
import { InheritedBadge } from "@/components/inheritance/InheritedBadge";
import { useShowInheritance } from "@/hooks/useHasChildren";
import { Plug } from "lucide-react";
import { List } from "@/components/admin/list";
import { DateTimeField } from "@/components/DateTime";
import { IdField } from "@/components/IdField";
import { BadgeField } from "@/components/BadgeField";
import { SelectInput } from "@/components/admin";
import { strategyChoices } from "./create";

const filters = [
  <SelectInput
    key="strategy"
    source="strategy"
    label="Strategy"
    choices={strategyChoices}
  />,
];

export function ConnectionsList() {
  const showInheritance = useShowInheritance();
  return (
    <List
      filters={filters}
      emptyState={{
        icon: Plug,
        description:
          "Connections are where users sign in from: a password database, a social provider or an enterprise directory.",
      }}
    >
      <DataTable rowClick="edit">
        <DataTable.Col source="id">
          <IdField source="id" />
        </DataTable.Col>
        <DataTable.Col source="name" cellClassName="font-medium" />
        <DataTable.Col source="strategy">
          <BadgeField source="strategy" />
        </DataTable.Col>
        {showInheritance && (
          <DataTable.Col label="Source">
            <InheritedBadge />
          </DataTable.Col>
        )}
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
