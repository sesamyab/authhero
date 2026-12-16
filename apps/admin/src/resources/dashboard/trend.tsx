import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";
import type { DailyStats } from "./ActivityChart";

/** Sums one statistic over a window of days, oldest first. */
function sum(days: DailyStats[], key: "logins" | "signups"): number {
  return days.reduce((total, d) => total + (d[key] ?? 0), 0);
}

/**
 * A statistic over the last `days` days and its change from the `days`
 * before, in percent: null when there is no earlier period to compare with
 * (too little history, or nothing in it).
 */
export function periodChange(
  stats: DailyStats[],
  key: "logins" | "signups",
  days = 30,
): { current: number; change: number | null } {
  const current = sum(stats.slice(-days), key);
  if (stats.length < days * 2) return { current, change: null };
  const previous = sum(stats.slice(-days * 2, -days), key);
  if (previous === 0) return { current, change: null };
  return {
    current,
    change: Math.round(((current - previous) / previous) * 100),
  };
}

/** A change in percent: green and up, red and down, grey when flat. */
export function TrendText({ change }: { change: number }) {
  const Icon = change > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 font-medium tabular-nums",
        change > 0 && "text-emerald-600 dark:text-emerald-400",
        change < 0 && "text-red-600 dark:text-red-400",
      )}
    >
      {change !== 0 ? <Icon className="size-3.5" aria-hidden /> : null}
      {change > 0 ? "+" : ""}
      {change}%
    </span>
  );
}
