import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export interface LoadingStateProps {
  /** Number of placeholder rows. */
  rows?: number;
  /** Read out by screen readers; not shown. */
  label?: string;
  className?: string;
}

/**
 * Placeholder rows while a section loads, in place of a bare "Loading…"
 * line, so the page keeps its shape.
 */
export function LoadingState({
  rows = 3,
  label = "Loading",
  className,
}: LoadingStateProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn("flex flex-col gap-2 py-2", className)}
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-9 w-full" />
      ))}
    </div>
  );
}
