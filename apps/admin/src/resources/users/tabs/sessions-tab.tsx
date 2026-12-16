import {
  DataTable,
  ListPagination,
  ReferenceManyField,
  TextField,
} from "@/components/admin";
import { JsonActionsButton } from "@/components/JsonActionsButton";
import { useRecordContext } from "ra-core";
import { DateTimeField } from "@/components/DateTime";
import { IdField } from "@/components/IdField";
import { EmptyState } from "@/components/states/EmptyState";
import { TabToolbar } from "@/components/TabToolbar";

interface SessionRecord {
  id: string;
  used_at?: string;
  idle_expires_at?: string;
  created_at?: string;
  revoked_at?: string | null;
  clients?: string[];
  device?: {
    last_ip?: string;
    last_user_agent?: string;
  };
}

function ClientsCell() {
  const record = useRecordContext<SessionRecord>();
  if (!record) return null;
  return <>{record.clients?.length ? record.clients.join(", ") : "—"}</>;
}

function StatusCell() {
  const record = useRecordContext<SessionRecord>();
  if (!record) return null;
  return <>{record.revoked_at ? "Revoked" : "Active"}</>;
}

export function SessionsTab() {
  return (
    <ReferenceManyField
      reference="sessions"
      target="user_id"
      sort={{ field: "used_at", order: "DESC" }}
      perPage={10}
      pagination={<ListPagination />}
      empty={<EmptyState compact title="No active sessions" />}
    >
      <TabToolbar
        actions={
          <>
            <JsonActionsButton />
          </>
        }
      />
      <DataTable rowClick="show" bulkActionButtons={false}>
        <DataTable.Col source="id">
          <IdField source="id" />
        </DataTable.Col>
        <DataTable.Col label="Used at">
          <DateTimeField source="used_at" />
        </DataTable.Col>
        <DataTable.Col label="Idle expires at">
          <DateTimeField source="idle_expires_at" />
        </DataTable.Col>
        <DataTable.Col label="IP">
          <TextField source="device.last_ip" empty="—" />
        </DataTable.Col>
        <DataTable.Col label="User agent">
          <TextField source="device.last_user_agent" empty="—" />
        </DataTable.Col>
        <DataTable.Col label="Client IDs">
          <ClientsCell />
        </DataTable.Col>
        <DataTable.Col label="Created at">
          <DateTimeField source="created_at" />
        </DataTable.Col>
        <DataTable.Col label="Status">
          <StatusCell />
        </DataTable.Col>
      </DataTable>
    </ReferenceManyField>
  );
}
