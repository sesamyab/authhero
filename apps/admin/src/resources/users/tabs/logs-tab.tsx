import {
  ColumnsButton,
  FilterButton,
  FilterForm,
  ListPagination,
  ReferenceManyField,
  SearchInput,
} from "@/components/admin";
import { FilterLiveForm } from "ra-core";
import type { FormHTMLAttributes } from "react";
import { JsonActionsButton } from "@/components/JsonActionsButton";
import { LogsTable, logFilters } from "../../logs/LogsTable";
import { EmptyState } from "@/components/states/EmptyState";

const SearchForm = (props: FormHTMLAttributes<HTMLFormElement>) => (
  <form {...props} className="flex w-full" />
);

export function LogsTab() {
  return (
    <ReferenceManyField
      reference="logs"
      target="user_id"
      sort={{ field: "date", order: "DESC" }}
      pagination={<ListPagination />}
      empty={<EmptyState compact title="No logs for this user" />}
    >
      {/* The same toolbar as the list pages: an unlabeled search, then the
          filter menu; filters added from it show on the row below. */}
      <div className="my-2 flex items-center gap-2">
        <div className="flex w-full max-w-sm">
          <FilterLiveForm formComponent={SearchForm}>
            <SearchInput source="q" className="flex-grow" />
          </FilterLiveForm>
        </div>
        <FilterButton filters={logFilters} resource="logs" />
        <div className="ml-auto flex items-center gap-2">
          <JsonActionsButton />
          <ColumnsButton />
        </div>
      </div>
      <FilterForm filters={logFilters} searchSource="q" />
      <LogsTable bulkActionButtons={false} />
    </ReferenceManyField>
  );
}
