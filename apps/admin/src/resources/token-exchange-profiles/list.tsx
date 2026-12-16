import { DataTable } from "@/components/admin";
import { useRecordContext } from "ra-core";
import { ArrowLeftRight } from "lucide-react";
import { List } from "@/components/admin/list";

function ModeField() {
  const record = useRecordContext<{ action_id?: string }>();
  return <>{record?.action_id ? "Action" : "Verify JWT"}</>;
}

export function TokenExchangeProfileList() {
  return (
    <List
      emptyState={{
        icon: ArrowLeftRight,
        description:
          "Token exchange profiles let an application trade an external token for one issued by this tenant.",
      }}
    >
      <DataTable rowClick="edit">
        <DataTable.Col source="name" cellClassName="font-medium" />
        <DataTable.Col source="subject_token_type" label="Subject token type" />
        <DataTable.Col label="Mode">
          <ModeField />
        </DataTable.Col>
      </DataTable>
    </List>
  );
}
