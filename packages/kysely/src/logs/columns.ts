import { fitJson, fitText } from "./fit";

/**
 * How many characters the adapter writes to each text column of `logs`, at
 * most. MySQL refuses a longer value; SQLite ignores column lengths. This is
 * the only place that defines them: `logs-column-lengths.spec.ts` fails when a
 * value could be longer than its column in the migrations.
 *
 * `details` is a `text` column, which holds 65,535 bytes: 8192 characters fit
 * even when each takes the maximum of 4 bytes.
 */
export const LOG_COLUMN_LENGTHS = {
  user_id: 255,
  ip: 255,
  type: 63,
  client_id: 255,
  client_name: 255,
  user_agent: 255,
  description: 255,
  details: 8192,
  user_name: 255,
  connection: 255,
  connection_id: 255,
  audience: 255,
  scope: 255,
  strategy: 255,
  strategy_type: 255,
  hostname: 255,
  auth0_client: 8192,
  country_code: 2,
  city_name: 255,
  latitude: 255,
  longitude: 255,
  time_zone: 255,
  continent_code: 2,
} as const;

/**
 * Columns written as they are. Shortening an identifier would file the entry
 * under another tenant or break the lookup by id, and `date` always is a
 * 24-character ISO timestamp.
 */
export const LOG_COLUMNS_NOT_SHORTENED = ["log_id", "tenant_id", "date"];

/**
 * The columns that 2026-12-23T12:00:00_logs_column_lengths widens, with their
 * length before it. Used only after the database refused a value, so that the
 * adapter works whether or not that migration has run.
 */
export const LOG_COLUMN_LENGTHS_BEFORE_WIDENING = {
  user_id: 64,
  type: 8,
  details: 2048,
} as const;

type LogColumn = keyof typeof LOG_COLUMN_LENGTHS;
export type WidenedLogColumn = keyof typeof LOG_COLUMN_LENGTHS_BEFORE_WIDENING;

function isWidened(column: string): column is WidenedLogColumn {
  return Object.hasOwn(LOG_COLUMN_LENGTHS_BEFORE_WIDENING, column);
}

const WIDENED_COLUMNS = Object.keys(LOG_COLUMN_LENGTHS_BEFORE_WIDENING).filter(
  isWidened,
);

/** `narrow` lists the columns that turned out not to be widened yet. */
export type NarrowLogColumns = ReadonlySet<WidenedLogColumn>;

export function logColumnLength(
  column: LogColumn,
  narrow: NarrowLogColumns,
): number {
  return isWidened(column) && narrow.has(column)
    ? LOG_COLUMN_LENGTHS_BEFORE_WIDENING[column]
    : LOG_COLUMN_LENGTHS[column];
}

export function fitLogText(
  column: LogColumn,
  value: string | undefined,
  narrow: NarrowLogColumns,
): string | undefined {
  return value && fitText(value, logColumnLength(column, narrow));
}

export function fitLogJson(
  column: LogColumn,
  value: unknown,
  narrow: NarrowLogColumns,
): string | undefined {
  return value ? fitJson(value, logColumnLength(column, narrow)) : undefined;
}

/**
 * The columns a "value too long" error is about, limited to the ones that may
 * not be widened yet. Empty for any other error.
 */
export function refusedLogColumns(error: unknown): WidenedLogColumn[] {
  const message = error instanceof Error ? error.message : String(error);
  // MySQL and PlanetScale: "Data too long for column 'details' at row 1".
  if (!/data too long/i.test(message)) return [];
  const column = /for column [`']?(\w+)/i.exec(message)?.[1];
  if (!column) return WIDENED_COLUMNS;
  return isWidened(column) ? [column] : [];
}
