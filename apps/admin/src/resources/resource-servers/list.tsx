import { DataTable } from "@/components/admin";
import { InheritedBadge } from "@/components/inheritance/InheritedBadge";
import { useShowInheritance } from "@/hooks/useHasChildren";
import { useRecordContext } from "ra-core";
import { Server } from "lucide-react";
import { List } from "@/components/admin/list";
import { DateTimeField } from "@/components/DateTime";

function ScopesCount() {
  const record = useRecordContext<{ scopes?: unknown[] }>();
  const n = record?.scopes?.length ?? 0;
  if (n === 0) return <>No scopes</>;
  return <>{`${n} scope${n === 1 ? "" : "s"}`}</>;
}

function OfflineAccess() {
  const record = useRecordContext<{ allow_offline_access?: boolean }>();
  return <>{record?.allow_offline_access ? "Yes" : "No"}</>;
}

function TokenLifetime() {
  const record = useRecordContext<{ token_lifetime?: number }>();
  return <>{`${record?.token_lifetime ?? 86400}s`}</>;
}

export function ResourceServerList() {
  const showInheritance = useShowInheritance();
  return (
    <List
      emptyState={{
        icon: Server,
        description:
          "An API describes a backend your applications call with access tokens, and the permissions it accepts.",
      }}
    >
      <DataTable rowClick="edit">
        <DataTable.Col source="name" cellClassName="font-medium" />
        <DataTable.Col source="identifier" />
        {showInheritance && (
          <DataTable.Col label="Source">
            <InheritedBadge />
          </DataTable.Col>
        )}
        <DataTable.Col label="Scopes">
          <ScopesCount />
        </DataTable.Col>
        <DataTable.Col label="Offline">
          <OfflineAccess />
        </DataTable.Col>
        <DataTable.Col label="Token lifetime">
          <TokenLifetime />
        </DataTable.Col>
        <DataTable.Col source="created_at">
          <DateTimeField source="created_at" />
        </DataTable.Col>
      </DataTable>
    </List>
  );
}
