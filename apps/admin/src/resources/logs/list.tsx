import { LogsTable, logFilters } from "./LogsTable";
import { ScrollText } from "lucide-react";
import { List } from "@/components/admin/list";

export function LogsList() {
  return (
    <List
      emptyState={{
        icon: ScrollText,
        description:
          "Sign-ins, sign-ups and API activity on this tenant show up here as they happen.",
      }}
      filters={logFilters}
      sort={{ field: "date", order: "DESC" }}
    >
      <LogsTable />
    </List>
  );
}
