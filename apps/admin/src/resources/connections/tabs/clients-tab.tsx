import { useCreatePath, useGetMany, useRecordContext } from "ra-core";
import { Link } from "react-router";
import { Badge } from "@/components/ui/badge";
import { LoadingState } from "@/components/states/LoadingState";
import { EmptyState } from "@/components/states/EmptyState";

interface ConnectionRecord {
  id: string;
  enabled_clients?: string[];
}

interface ClientRecord {
  id: string;
  name?: string;
}

export function ClientsTab() {
  const record = useRecordContext<ConnectionRecord>();
  const createPath = useCreatePath();
  const enabledIds = record?.enabled_clients ?? [];

  const { data: clients, isLoading } = useGetMany<ClientRecord>(
    "clients",
    { ids: enabledIds },
    { enabled: enabledIds.length > 0 },
  );

  if (!record) return null;

  if (enabledIds.length === 0) {
    return (
      <EmptyState
        compact
        title="No applications use this connection"
        description="Turn the connection on for an application on that application's Connections tab."
      />
    );
  }

  if (isLoading) {
    return <LoadingState label="Loading clients" />;
  }

  const enabledSet = new Set(enabledIds);
  const linked = (clients ?? []).filter((c) => enabledSet.has(c.id));
  const linkedIds = new Set(linked.map((c) => c.id));
  const missing = enabledIds.filter((id) => !linkedIds.has(id));

  return (
    <div className="flex flex-wrap gap-2">
      {linked.map((client) => (
        <Link
          key={client.id}
          to={createPath({
            resource: "clients",
            id: client.id,
            type: "edit",
          })}
        >
          <Badge variant="secondary" className="cursor-pointer">
            {client.name ?? client.id}
          </Badge>
        </Link>
      ))}
      {missing.map((id) => (
        <Badge key={id} variant="outline">
          {id}
        </Badge>
      ))}
    </div>
  );
}
