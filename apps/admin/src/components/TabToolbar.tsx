import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The row above a table in a tab: what narrows or explains the table
 * (search, a scope picker, a short description) on the left, and what acts
 * on it (Add, Invite, …) on the right, the way a list page puts its
 * actions. One row, so no button sits alone above the table.
 */
export function TabToolbar({
  children,
  actions,
  className,
}: {
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3",
        className,
      )}
    >
      {children ? (
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
          {children}
        </div>
      ) : null}
      {actions ? (
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {actions}
        </div>
      ) : null}
    </div>
  );
}
