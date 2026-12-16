import { useListContextWithProps } from "ra-core";
import { SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/states/EmptyState";

export interface TableEmptyProps {
  /** Shown when nothing is filtered and there are no rows. */
  title?: string;
  description?: string;
}

/**
 * What a DataTable shows with no rows. A search or filter that matches
 * nothing says so and offers to clear it; an empty table in a tab says it
 * has nothing yet. Pass it as `<DataTable>`; lists
 * with no records at all get List's empty state with a Create button
 * before the table is rendered.
 */
export function TableEmpty({
  title = "Nothing here yet",
  description,
}: TableEmptyProps) {
  const { filterValues, setFilters } = useListContextWithProps({});
  const filtered = Object.values(filterValues ?? {}).some(
    (value) => value !== undefined && value !== "" && value !== null,
  );

  if (filtered) {
    return (
      <EmptyState
        compact
        icon={SearchX}
        title="No matches"
        description="Nothing matches your search or filters."
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setFilters?.({}, [])}
          >
            Clear filters
          </Button>
        }
      />
    );
  }
  return <EmptyState compact title={title} description={description} />;
}
