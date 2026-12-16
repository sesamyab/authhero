import { Link } from "react-router-dom";
import type { RaRecord } from "ra-core";
import { useDataProvider, useRecordContext } from "ra-core";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isLockedInheritedRow } from "@/lib/syncedRows";
import {
  DataTable,
  FilterForm,
  ListPagination,
  ReferenceManyField,
  SearchInput,
} from "@/components/admin";
import { JsonActionsButton } from "@/components/JsonActionsButton";
import { TabToolbar } from "@/components/TabToolbar";
import { EmptyState } from "@/components/states/EmptyState";
import { ConfirmIconButton } from "@/components/ConfirmIconButton";

interface ScopeRecord extends RaRecord {
  resource_server_id: string;
  value: string;
  description?: string;
}

function RemoveScopeCell() {
  const record = useRecordContext<ScopeRecord>();
  const dataProvider = useDataProvider();
  if (!record) return null;
  return (
    <ConfirmIconButton
      label="Remove scope"
      title="Remove scope?"
      content={
        <>
          Remove the scope <strong>{record.value}</strong>?
        </>
      }
      success="Scope removed"
      errorPrefix="Error removing scope"
      onConfirm={() =>
        dataProvider.delete("resource-server-scopes", {
          id: record.id,
          previousData: record,
        })
      }
    />
  );
}

export function ScopesTab() {
  const record = useRecordContext<{
    id?: string;
    is_system?: boolean;
    override?: string | null;
  }>();
  const rsId = record?.id ? String(record.id) : undefined;
  // System servers and copies whose parent allows no changes are read-only.
  const isSystem = !!record?.is_system || isLockedInheritedRow(record);

  if (!rsId) return null;

  const editPath = (scope: ScopeRecord) =>
    `/resource-servers/${rsId}/scopes/${encodeURIComponent(scope.value)}/edit`;

  const addScope = (
    <Button asChild type="button">
      <Link to={`/resource-servers/${rsId}/scopes/create`}>
        <Plus className="h-4 w-4 mr-1" />
        Add scope
      </Link>
    </Button>
  );

  return (
    <div className="flex flex-col gap-4">
      <ReferenceManyField
        reference="resource-server-scopes"
        target="resource_server_id"
        sort={{ field: "value", order: "ASC" }}
        pagination={<ListPagination />}
        empty={
          <EmptyState
            compact
            title="No scopes defined"
            description="Scopes are the permissions applications can request for this API."
            action={isSystem ? null : addScope}
          />
        }
      >
        <TabToolbar
          actions={
            <>
              {isSystem ? null : addScope}
              <JsonActionsButton />
            </>
          }
        >
          <FilterForm filters={[<SearchInput key="q" source="q" alwaysOn />]} />
        </TabToolbar>
        <DataTable
          rowClick={(_id, _r, scope) => editPath(scope as ScopeRecord)}
          bulkActionButtons={false}
        >
          <DataTable.Col source="value" label="Scope" />
          <DataTable.Col source="description" label="Description" />
          {!isSystem && (
            <DataTable.Col label="">
              <RemoveScopeCell />
            </DataTable.Col>
          )}
        </DataTable>
      </ReferenceManyField>
    </div>
  );
}
