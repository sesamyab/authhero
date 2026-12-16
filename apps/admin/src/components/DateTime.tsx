import { useFieldValue } from "ra-core";
import {
  formatDate,
  formatDateTime,
  formatExact,
  formatRelative,
  parseDate,
} from "@/lib/dates";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

export interface DateTimeProps {
  value: unknown;
  /** "5 minutes ago" within a week, the date beyond that. For activity feeds. */
  relative?: boolean;
  /** Date only, without the time. */
  dateOnly?: boolean;
  /** Shown when there is no valid date. */
  empty?: string;
  className?: string;
}

/**
 * A date in the viewer's locale and time zone, short enough for a table:
 * "15 Dec 2026, 10:32". Hovering shows the exact moment, including UTC.
 * Use it for every date shown in the admin, so they all read the same way.
 */
export function DateTime({
  value,
  relative,
  dateOnly,
  empty = "—",
  className,
}: DateTimeProps) {
  const date = parseDate(value);
  if (!date) {
    return <span className="text-muted-foreground">{empty}</span>;
  }
  const text = relative
    ? formatRelative(date)
    : dateOnly
      ? formatDate(date)
      : formatDateTime(date);
  return (
    // The same tooltip as the table headings, not the browser's title.
    <Tooltip>
      <TooltipTrigger asChild>
        <time
          dateTime={date.toISOString()}
          className={className ?? "whitespace-nowrap"}
        >
          {text}
        </time>
      </TooltipTrigger>
      <TooltipContent>{formatExact(date)}</TooltipContent>
    </Tooltip>
  );
}

/** `DateTime` for the record's `source`, for DataTable columns and show pages. */
export function DateTimeField({
  source,
  ...props
}: Omit<DateTimeProps, "value"> & { source: string }) {
  const value = useFieldValue({ source });
  return <DateTime value={value} {...props} />;
}
