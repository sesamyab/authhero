import { DateTime } from "@/components/DateTime";

/** Relative time for activity: "5 minutes ago", the date beyond a week. */
export function DateAgo({ date }: { date?: string }) {
  return <DateTime value={date} relative />;
}
