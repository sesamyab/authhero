import { Kysely, sql } from "kysely";
import { nanoid } from "nanoid";
import { LogInsert, Log } from "@authhero/adapter-interfaces";
import { Database } from "../db";
import {
  fitLogJson,
  fitLogText,
  logColumnLength,
  NarrowLogColumns,
  refusedLogColumns,
  WidenedLogColumn,
} from "./columns";
import { characterLength, fitJson, fitWords } from "./fit";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Before `logs.type` is widened, a long type is stored cut short. `details`
 * then starts with the full one as `log_type`. Its space is reserved, so the
 * other entries get up to about 60 characters less.
 */
function fitDetails(
  log: LogInsert,
  narrow: NarrowLogColumns,
): string | undefined {
  const { details, type } = log;
  if (characterLength(type) <= logColumnLength("type", narrow)) {
    return fitLogJson("details", details, narrow);
  }
  const start = `{"log_type":${JSON.stringify(type)}`;
  const { log_type: _, ...rest } = isRecord(details)
    ? details
    : { log_type: undefined, ...(details ? { details } : {}) };
  // The comma takes the place of the opening bracket of `rest`.
  const restJson = fitJson(
    rest,
    logColumnLength("details", narrow) - characterLength(start),
  );
  return !restJson || restJson === "{}"
    ? `${start}}`
    : `${start},${restJson.slice(1)}`;
}

function toRow(log: LogInsert, narrow: NarrowLogColumns) {
  const { location_info: location } = log;

  const text = (
    column: Parameters<typeof fitLogText>[0],
    value: string | undefined,
  ) => fitLogText(column, value, narrow);
  // A shortened country or continent code would be the code of another one.
  const code = (
    column: "country_code" | "continent_code",
    value: string | undefined,
  ) =>
    value && characterLength(value) <= logColumnLength(column, narrow)
      ? value
      : undefined;

  return {
    date: log.date,
    isMobile: log.isMobile ? 1 : 0,
    // A type cut to the old length is not a LogType anymore.
    type: sql<Log["type"]>`${fitLogText("type", log.type, narrow)}`,
    user_id: text("user_id", log.user_id),
    ip: text("ip", log.ip),
    client_id: text("client_id", log.client_id),
    client_name: text("client_name", log.client_name),
    user_agent: text("user_agent", log.user_agent),
    description: text("description", log.description),
    user_name: text("user_name", log.user_name),
    connection: text("connection", log.connection),
    connection_id: text("connection_id", log.connection_id),
    audience: text("audience", log.audience),
    // Half a scope name could read as another scope.
    scope: log.scope && fitWords(log.scope, logColumnLength("scope", narrow)),
    strategy: text("strategy", log.strategy),
    strategy_type: text("strategy_type", log.strategy_type),
    hostname: text("hostname", log.hostname),
    auth0_client: fitLogJson("auth0_client", log.auth0_client, narrow),
    details: fitDetails(log, narrow),
    country_code: code("country_code", location?.country_code),
    city_name: text("city_name", location?.city_name),
    latitude: text("latitude", location?.latitude),
    longitude: text("longitude", location?.longitude),
    time_zone: text("time_zone", location?.time_zone),
    continent_code: code("continent_code", location?.continent_code),
  };
}

export function createLog(db: Kysely<Database>) {
  return async (tenant_id: string, log: LogInsert): Promise<Log> => {
    const log_id = log.log_id || nanoid();
    const narrow = new Set<WidenedLogColumn>();

    for (;;) {
      const row = { ...toRow(log, narrow), log_id, tenant_id };
      try {
        await db.insertInto("logs").values(row).execute();
        return { ...log, log_id, user_agent: row.user_agent };
      } catch (error) {
        // The database doesn't have the wider columns yet: use the old length
        // of the refused column. Each round narrows at least one column.
        const refused = refusedLogColumns(error).filter(
          (column) => !narrow.has(column),
        );
        if (refused.length === 0) throw error;
        refused.forEach((column) => narrow.add(column));
      }
    }
  };
}
