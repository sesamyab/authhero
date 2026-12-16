import { formatDistanceToNowStrict } from "date-fns";

/** A stored date (ISO string, epoch ms or Date) as a Date, or null if invalid. */
export function parseDate(value: unknown): Date | null {
  if (value == null || value === "") return null;
  const date =
    value instanceof Date
      ? value
      : typeof value === "string" || typeof value === "number"
        ? new Date(value)
        : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

/** "15 Dec 2026, 10:32" in the viewer's locale and time zone. */
export function formatDateTime(date: Date, locales?: string | string[]) {
  return new Intl.DateTimeFormat(locales, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

/** "15 Dec 2026" in the viewer's locale and time zone. */
export function formatDate(date: Date, locales?: string | string[]) {
  return new Intl.DateTimeFormat(locales, { dateStyle: "medium" }).format(date);
}

const RELATIVE_LIMIT_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * "5 minutes ago" or "in 3 days" within a week of now; the absolute date and
 * time beyond that, where "5 months ago" says less than the date itself.
 */
export function formatRelative(
  date: Date,
  now: Date = new Date(),
  locales?: string | string[],
) {
  const diff = date.getTime() - now.getTime();
  if (Math.abs(diff) > RELATIVE_LIMIT_MS) return formatDateTime(date, locales);
  if (Math.abs(diff) < 60 * 1000) return "just now";
  return formatDistanceToNowStrict(date, { addSuffix: true });
}

/** The exact moment for a tooltip: local time with seconds, plus UTC. */
export function formatExact(date: Date, locales?: string | string[]) {
  const local = new Intl.DateTimeFormat(locales, {
    dateStyle: "full",
    timeStyle: "long",
  }).format(date);
  return `${local}\n${date.toISOString()}`;
}
