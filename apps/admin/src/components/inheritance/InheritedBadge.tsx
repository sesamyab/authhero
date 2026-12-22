import { useRecordContext } from "ra-core";
import { Badge } from "@/components/ui/badge";
import { hookScope } from "@/lib/hookScope";
import { isSyncedRowId, rowIdOf } from "@/lib/syncedRows";

/** List cell: "inherited" for rows a sync copied from a parent. */
export function InheritedBadge({ fallback }: { fallback?: string }) {
  const record = useRecordContext<{
    id?: string;
    hook_id?: string;
    scope?: string | null;
    metadata?: unknown;
  }>();
  if (!record) return null;
  if (isSyncedRowId(rowIdOf(record))) {
    return <Badge variant="secondary">inherited</Badge>;
  }
  const scope = record.hook_id ? hookScope(record) : record.scope;
  if (scope === "shared" || scope === "platform") {
    return <Badge variant="outline">{scope}</Badge>;
  }
  return <>{fallback ?? "local"}</>;
}
