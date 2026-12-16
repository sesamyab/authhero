import { DataTable } from "@/components/admin";
import { useRecordContext } from "ra-core";
import { Activity } from "lucide-react";
import { List } from "@/components/admin/list";
import { SelectInput } from "@/components/admin";
import { statusChoices, typeChoices } from "./logStreamConstants";
import { BadgeField } from "@/components/BadgeField";

function EndpointField() {
  const record = useRecordContext<{
    type?: string;
    sink?: {
      http_endpoint?: string;
      aws_region?: string;
      delivery_stream_name?: string;
    };
  }>();
  if (record?.type === "firehose") {
    const { delivery_stream_name, aws_region } = record.sink ?? {};
    return (
      <>
        {delivery_stream_name ? `${delivery_stream_name} (${aws_region})` : "—"}
      </>
    );
  }
  return <>{record?.sink?.http_endpoint ?? "—"}</>;
}

const filters = [
  <SelectInput key="type" source="type" label="Type" choices={typeChoices} />,
  <SelectInput
    key="status"
    source="status"
    label="Status"
    choices={statusChoices}
  />,
];

export function LogStreamsList() {
  return (
    <List
      filters={filters}
      emptyState={{
        icon: Activity,
        description:
          "Log streams send this tenant's logs to another service as they happen.",
      }}
    >
      <DataTable rowClick="edit">
        <DataTable.Col source="name" cellClassName="font-medium" />
        <DataTable.Col source="type" />
        <DataTable.Col source="status">
          <BadgeField source="status" status />
        </DataTable.Col>
        <DataTable.Col label="Endpoint">
          <EndpointField />
        </DataTable.Col>
      </DataTable>
    </List>
  );
}
