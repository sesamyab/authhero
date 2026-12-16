import { useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { format, parseISO } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ViewSwitch } from "@/components/ViewSwitch";
import { cn } from "@/lib/utils";

export interface DailyStats {
  date: string;
  logins: number;
  signups: number;
  leaked_passwords?: number;
}

export type Period = "7" | "30" | "90";

const PERIODS: { value: Period; label: string }[] = [
  { value: "7", label: "7d" },
  { value: "30", label: "30d" },
  { value: "90", label: "90d" },
];

function formatDate(value: unknown, pattern: string): string {
  try {
    return format(parseISO(String(value)), pattern);
  } catch {
    return String(value);
  }
}

const SERIES = [
  { key: "Logins", color: "var(--chart-1)" },
  { key: "Signups", color: "var(--chart-3)" },
] as const;

type SeriesKey = (typeof SERIES)[number]["key"];

/**
 * Round values for the y axis: 0, then steps of 1, 2 or 5 times a power of
 * ten, at most five steps up to just above the highest value.
 */
export function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const rough = max / 5;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step =
    [1, 2, 5, 10].map((m) => m * magnitude).find((s) => s >= rough) ??
    10 * magnitude;
  const top = Math.ceil(max / step) * step;
  return Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
}

/** The hover card, styled like the admin's popovers. */
interface TooltipItem {
  dataKey?: unknown;
  name?: unknown;
  value?: unknown;
  color?: string;
}

function ChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: readonly TooltipItem[];
  label?: unknown;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <div className="mb-1 font-medium">
        {formatDate(label, "EEE, MMM d, yyyy")}
      </div>
      {payload.map((item) => (
        <div key={String(item.dataKey)} className="flex items-center gap-2">
          <span
            className="size-2 rounded-full"
            style={{ background: item.color }}
            aria-hidden
          />
          <span className="text-muted-foreground">{String(item.name)}</span>
          <span className="ml-auto pl-4 font-medium tabular-nums">
            {Number(item.value).toLocaleString()}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * Logins and signups per day as two lines on one chart, with a switch for
 * the period. Clicking a series in the legend hides it, so the other one
 * gets the whole height. `stats` holds the longest period, oldest first.
 */
export function ActivityChart({
  stats,
  loading,
  unavailable,
}: {
  stats: DailyStats[];
  loading?: boolean;
  /** The statistics request failed, e.g. analytics is not set up. */
  unavailable?: boolean;
}) {
  const [period, setPeriod] = useState<Period>("30");
  const [hidden, setHidden] = useState<Set<SeriesKey>>(new Set());
  const data = stats.slice(-Number(period)).map((s) => ({
    date: s.date,
    Logins: s.logins ?? 0,
    Signups: s.signups ?? 0,
  }));
  // A new tenant has only zeros: say so instead of drawing flat lines.
  const empty = data.every((d) => d.Logins === 0 && d.Signups === 0);
  const visible = SERIES.filter((s) => !hidden.has(s.key));
  const max = Math.max(0, ...data.flatMap((d) => visible.map((s) => d[s.key])));
  const ticks = niceTicks(max);

  const toggle = (key: SeriesKey) =>
    setHidden((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      // Keep one line showing.
      else if (next.size < SERIES.length - 1) next.add(key);
      return next;
    });

  return (
    // Fills its grid row, so it ends level with the side column.
    <Card className="h-full gap-3">
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <CardTitle className="text-base font-semibold">Activity</CardTitle>
        <ViewSwitch
          aria-label="Period"
          value={period}
          onChange={setPeriod}
          options={PERIODS}
        />
      </CardHeader>
      <CardContent className="flex min-h-[220px] flex-1 flex-col gap-2">
        {loading ? (
          <Skeleton className="w-full flex-1" />
        ) : unavailable ? (
          <p className="py-16 text-center text-sm text-muted-foreground">
            Statistics are not available for this tenant right now.
          </p>
        ) : empty ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-1 py-16 text-center">
            <p className="text-sm font-medium">No activity yet</p>
            <p className="text-sm text-muted-foreground">
              Logins and signups will show here once people start signing in.
            </p>
          </div>
        ) : (
          <>
            {/* Absolute, so the chart takes the card's height without
                pushing it. */}
            <div className="relative flex-1">
              <div className="absolute inset-0">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data} margin={{ top: 4, right: 8, left: 0 }}>
                    <CartesianGrid vertical={false} stroke="var(--border)" />
                    <XAxis
                      dataKey="date"
                      tick={{ fontSize: 11 }}
                      tickFormatter={(v) => formatDate(v, "MMM d")}
                      interval="preserveStartEnd"
                      minTickGap={24}
                      tickLine={false}
                      axisLine={{ stroke: "var(--border)" }}
                    />
                    <YAxis
                      tick={{ fontSize: 11 }}
                      width={40}
                      tickLine={false}
                      axisLine={false}
                      domain={[0, ticks[ticks.length - 1]]}
                      ticks={ticks}
                      tickFormatter={(v: number) => v.toLocaleString()}
                    />
                    <Tooltip
                      // Recharts fills in active, payload and label.
                      content={<ChartTooltip />}
                      cursor={{ stroke: "var(--border)" }}
                    />
                    {visible.map((s) => (
                      <Line
                        key={s.key}
                        type="linear"
                        dataKey={s.key}
                        stroke={s.color}
                        strokeWidth={2}
                        dot={false}
                        isAnimationActive={false}
                      />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div className="flex justify-center gap-1">
              {SERIES.map((s) => {
                const shown = !hidden.has(s.key);
                return (
                  <button
                    key={s.key}
                    type="button"
                    aria-pressed={shown}
                    onClick={() => toggle(s.key)}
                    className={cn(
                      "flex items-center gap-1.5 rounded-md px-2 py-1 text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                      !shown && "text-muted-foreground line-through",
                    )}
                  >
                    <span
                      className="size-2 rounded-full"
                      style={{
                        background: shown ? s.color : "var(--muted-foreground)",
                      }}
                      aria-hidden
                    />
                    {s.key}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
