import { DataTable } from "@/components/admin";
import { Globe } from "lucide-react";
import { List } from "@/components/admin/list";
import { IdField } from "@/components/IdField";
import { BadgeField } from "@/components/BadgeField";
import { SelectInput } from "@/components/admin";

const filters = [
  <SelectInput
    key="status"
    source="status"
    label="Status"
    choices={[
      { id: "ready", name: "Ready" },
      { id: "pending_verification", name: "Pending verification" },
      { id: "pending", name: "Pending" },
      { id: "disabled", name: "Disabled" },
    ]}
  />,
  <SelectInput
    key="type"
    source="type"
    label="Certificates"
    choices={[
      { id: "auth0_managed_certs", name: "Managed" },
      { id: "self_managed_certs", name: "Self-managed" },
    ]}
  />,
];

export function DomainList() {
  return (
    <List
      filters={filters}
      emptyState={{
        icon: Globe,
        description:
          "Serve the login page from your own domain instead of the default one.",
      }}
    >
      <DataTable rowClick="edit">
        <DataTable.Col source="custom_domain_id" label="ID">
          <IdField source="custom_domain_id" />
        </DataTable.Col>
        <DataTable.Col source="domain" cellClassName="font-medium" />
        <DataTable.Col source="status">
          <BadgeField source="status" status />
        </DataTable.Col>
        <DataTable.Col source="primary" />
        <DataTable.Col source="type">
          <BadgeField source="type" />
        </DataTable.Col>
      </DataTable>
    </List>
  );
}
