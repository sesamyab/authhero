import type { ComponentProps } from "react";
import { Table } from "@/components/ui/table";

/**
 * A hand-built `Table` in the same bordered frame as `DataTable`, for tables
 * in tabs and cards that do not come from a list.
 */
export function FramedTable(props: ComponentProps<typeof Table>) {
  return (
    <div className="rounded-md border">
      <Table {...props} />
    </div>
  );
}
