import { getLogTypeCategory } from "@/lib/logs";
import { StatusBadge, type StatusTone } from "@/components/StatusBadge";

const BADGES: Record<string, { tone: StatusTone; label: string }> = {
  success: { tone: "success", label: "Success" },
  failure: { tone: "danger", label: "Failed" },
  warning: { tone: "warning", label: "Warning" },
};

/** A log entry's outcome as a badge: Success, Failed, Warning or Info. */
export function LogStatusBadge({ type }: { type: string }) {
  const badge = BADGES[getLogTypeCategory(type)] ?? {
    tone: "neutral" as const,
    label: "Info",
  };
  return <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>;
}
