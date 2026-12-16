import type { ComponentProps } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export type StatusTone = "success" | "warning" | "danger" | "neutral";

const TONE_CLASS: Record<StatusTone, string> = {
  success:
    "border-transparent bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  warning:
    "border-transparent bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  danger:
    "border-transparent bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200",
  neutral: "border-transparent bg-secondary text-secondary-foreground",
};

/**
 * A state as a coloured badge, the same colour for the same meaning on
 * every page: green for good (verified, active, deployed), amber for
 * waiting or paused, red for failed, blocked or revoked, grey otherwise.
 */
export function StatusBadge({
  tone = "neutral",
  className,
  ...props
}: ComponentProps<typeof Badge> & { tone?: StatusTone }) {
  return <Badge className={cn(TONE_CLASS[tone], className)} {...props} />;
}

const TONE_BY_VALUE: Record<string, StatusTone> = {
  active: "success",
  built: "success",
  current: "success",
  deployed: "success",
  done: "success",
  enabled: "success",
  final: "success",
  ready: "success",
  succeeded: "success",
  success: "success",
  verified: "success",
  pending: "warning",
  pending_verification: "warning",
  paused: "warning",
  retiring: "warning",
  draft: "neutral",
  blocked: "danger",
  canceled: "neutral",
  cancelled: "neutral",
  disabled: "neutral",
  error: "danger",
  expired: "neutral",
  failed: "danger",
  revoked: "danger",
  suspended: "danger",
};

/** The tone of a common status value ("active", "failed", …); grey if unknown. */
export function statusTone(value: unknown): StatusTone {
  return TONE_BY_VALUE[String(value).toLowerCase()] ?? "neutral";
}
