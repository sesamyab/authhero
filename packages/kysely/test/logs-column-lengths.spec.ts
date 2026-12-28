import { describe, expect, it, vi } from "vitest";
import {
  DummyDriver,
  Kysely,
  MysqlAdapter,
  MysqlIntrospector,
  MysqlQueryCompiler,
} from "kysely";
import { LogInsert, LogTypes } from "@authhero/adapter-interfaces";
import { Database } from "../src";
import migrations from "../migrate/migrations";
import { createLog } from "../src/logs/create";
import {
  LOG_COLUMN_LENGTHS,
  LOG_COLUMN_LENGTHS_BEFORE_WIDENING,
  LOG_COLUMNS_NOT_SHORTENED,
} from "../src/logs/columns";
import { fitJson, fitText, fitWords } from "../src/logs/fit";
import { getTestServer } from "./helpers/test-server";

const WIDENING = "2026-12-23T12:00:00_logs_column_lengths";

type Columns = Record<string, string>;
type Row = Record<string, unknown>;

/** A MySQL-compiling Kysely that hands every statement to `onQuery`. */
function mysqlDb(
  onQuery: (sql: string, parameters: readonly unknown[]) => void,
) {
  return new Kysely<Database>({
    dialect: {
      createAdapter: () => new MysqlAdapter(),
      createDriver: () => {
        const driver = new DummyDriver();
        return Object.assign(driver, {
          acquireConnection: async () => ({
            executeQuery: async (query: {
              sql: string;
              parameters: readonly unknown[];
            }) => {
              onQuery(query.sql, query.parameters);
              return { rows: [] };
            },
            streamQuery: async function* () {},
          }),
        });
      },
      createIntrospector: (db) => new MysqlIntrospector(db),
      createQueryCompiler: () => new MysqlQueryCompiler(),
    },
  });
}

/** The types of the `logs` columns after the migrations, read from their SQL. */
async function logsColumns(options: { until?: string } = {}): Promise<Columns> {
  const columns: Columns = {};
  const db = mysqlDb((sql) => {
    if (/^\s*create table `logs`/i.test(sql)) {
      for (const [, name, type] of sql.matchAll(/`(\w+)` (\w+(?:\(\d+\))?)/g)) {
        columns[name!] = type!.toLowerCase();
      }
    } else if (/^\s*alter table `logs`/i.test(sql)) {
      for (const [, name, type] of sql.matchAll(
        /(?:modify|add) column `(\w+)` (\w+(?:\(\d+\))?)/gi,
      )) {
        columns[name!] = type!.toLowerCase();
      }
    }
  });
  for (const [name, migration] of Object.entries(migrations)) {
    if (name === options.until) break;
    try {
      await migration.up(db);
    } catch (error) {
      // Some migrations read rows and fail on the empty answers. Only the ones
      // that touch `logs` matter here.
      if (/logs/i.test(name) || /baseline/.test(name)) throw error;
    }
  }
  return columns;
}

/** Characters a column holds, with 4 bytes each for the byte-sized `text`. */
function capacity(type: string): number {
  const varchar = /^varchar\((\d+)\)$/.exec(type);
  if (varchar) return Number(varchar[1]);
  if (type === "text") return Math.floor(65_535 / 4);
  throw new Error(`unexpected column type ${type}`);
}

/** An adapter on a strict MySQL with these columns, and the rows it stored. */
function strictLogs(columns: Columns) {
  const rows: Row[] = [];
  const refused: string[] = [];
  const db = mysqlDb((sql, parameters) => {
    const names = [...sql.split("values")[0]!.matchAll(/`(\w+)`/g)]
      .map((match) => match[1]!)
      .filter((name) => name !== "logs");
    const row = Object.fromEntries(names.map((n, i) => [n, parameters[i]]));
    for (const [name, value] of Object.entries(row)) {
      if (typeof value !== "string") continue;
      if ([...value].length > capacity(columns[name]!)) {
        refused.push(name);
        throw new Error(`Data too long for column '${name}' at row 1`);
      }
    }
    rows.push(row);
  });
  return { create: createLog(db), rows, refused };
}

/** Every field far over its limit, in characters of the given kind. */
function longLog(character: string): LogInsert {
  const long = character.repeat(20_000);
  return {
    type: LogTypes.SUCCESSFUL_AUTHENTICATION_METHOD_OPERATION_MY_ACCOUNT,
    date: new Date().toISOString(),
    isMobile: false,
    description: long,
    ip: long,
    user_agent: long,
    user_id: long,
    user_name: long,
    connection: long,
    connection_id: long,
    client_id: long,
    client_name: long,
    audience: long,
    scope: long,
    strategy: long,
    strategy_type: long,
    hostname: long,
    auth0_client: { name: long, version: "1" },
    details: {
      impersonation: { actor: "auth0|1" },
      request: { method: "POST", body: { note: long, ok: true } },
      response: { statusCode: 400, body: long },
      login_session_id: "session",
    },
    location_info: {
      country_code: long,
      city_name: long,
      latitude: long,
      longitude: long,
      time_zone: long,
      continent_code: long,
    },
  };
}

const CHARACTERS = [
  ["ASCII", "a"],
  ["emoji", "😀"],
  ["escaped", '"'],
  ["control", "\u0001"],
  ["lone surrogate", "\ud83d"],
] as const;

describe("logs column lengths", () => {
  it("the limits are not above the columns in the migrations", async () => {
    const after = await logsColumns();
    for (const [column, limit] of Object.entries(LOG_COLUMN_LENGTHS)) {
      expect(limit, column).toBeLessThanOrEqual(capacity(after[column]!));
    }
    const before = await logsColumns({ until: WIDENING });
    for (const [column, limit] of Object.entries(
      LOG_COLUMN_LENGTHS_BEFORE_WIDENING,
    )) {
      expect(limit, column).toBeLessThanOrEqual(capacity(before[column]!));
    }
  });

  it("every column the adapter writes has a limit or is listed without one", async () => {
    const { create, rows } = strictLogs(await logsColumns());
    await create("tenant", { ...longLog("a"), location_info: undefined });
    await create("tenant", {
      ...longLog("a"),
      location_info: {
        country_code: "SE",
        city_name: "Stockholm",
        latitude: "59.3",
        longitude: "18.1",
        time_zone: "Europe/Stockholm",
        continent_code: "EU",
      },
    });
    const known = [
      ...Object.keys(LOG_COLUMN_LENGTHS),
      ...LOG_COLUMNS_NOT_SHORTENED,
      "isMobile",
    ];
    expect(Object.keys(rows[1]!).sort()).toEqual(known.sort());
  });

  it.each(CHARACTERS)(
    "stores a log with long values (%s)",
    async (_, character) => {
      const { create, rows, refused } = strictLogs(await logsColumns());
      await create("tenant", longLog(character));

      expect(refused).toEqual([]);
      const row = rows[0]!;
      expect(row.type).toBe("my_account_authentication_method_succeeded");
      expect(row.country_code).toBeUndefined();
      const details = JSON.parse(String(row.details));
      expect(details).toMatchObject({
        impersonation: { actor: "auth0|1" },
        request: { method: "POST", body: { ok: true } },
        response: { statusCode: 400 },
        login_session_id: "session",
      });
      expect(details.response.body.endsWith("…")).toBe(true);
      expect([...String(row.details)].length).toBeGreaterThan(8000);
      expect(JSON.parse(String(row.auth0_client)).version).toBe("1");
    },
  );

  it.each(CHARACTERS)(
    "stores it before the columns are widened (%s)",
    async (_, character) => {
      const { create, rows, refused } = strictLogs(
        await logsColumns({ until: WIDENING }),
      );
      await create("tenant", longLog(character));

      expect([...refused].sort()).toEqual(["details", "type", "user_id"]);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.type).toBe("my_accou");
      expect(JSON.parse(String(rows[0]!.details))).toMatchObject({
        log_type: "my_account_authentication_method_succeeded",
        login_session_id: "session",
      });
    },
  );

  it.each([
    ["an array", [1]],
    ["a string", "text"],
    ["missing", undefined],
    ["using the same key", { log_type: "other", a: 1 }],
    [
      "many small entries",
      Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`k${i}`, 0])),
    ],
  ])("keeps the full type when details is %s", async (_, details) => {
    const { create, rows } = strictLogs(await logsColumns({ until: WIDENING }));
    const type = LogTypes.ACTIONS_EXECUTION_FAILED;
    await create("t", { type, date: "2026-01-01", isMobile: false, details });
    const stored = JSON.parse(String(rows[0]!.details));
    expect(stored.log_type).toBe(type);
    if (Array.isArray(details) || typeof details === "string") {
      expect(stored.details).toEqual(details);
    }
  });

  it("does not try again when the values fit the old columns", async () => {
    const { create, refused, rows } = strictLogs(
      await logsColumns({ until: WIDENING }),
    );
    await create("tenant", {
      type: "s",
      date: new Date().toISOString(),
      isMobile: false,
      details: { a: 1 },
    });
    expect(refused).toEqual([]);
    expect(rows[0]!.details).toBe('{"a":1}');
  });

  it("every log type fits, and is stored in full", async () => {
    const { create, rows } = strictLogs(await logsColumns());
    const types = Object.values(LogTypes);
    for (const type of types) {
      await create("t", { type, date: "2026-01-01", isMobile: false });
    }
    expect(rows.map((row) => row.type)).toEqual(types);
  });

  it.each([
    "Data too long for column 'tenant_id' at row 1",
    "Duplicate entry 'x' for key 'PRIMARY'",
  ])("passes on other errors: %s", async (message) => {
    const query = vi.fn(() => {
      throw new Error(message);
    });
    await expect(createLog(mysqlDb(query))("t", longLog("a"))).rejects.toThrow(
      message,
    );
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("reads long details back as an object", async () => {
    const { data } = await getTestServer();
    const { log_id } = await data.logs.create("t", longLog("a"));
    const log = await data.logs.get("t", log_id);
    expect(log?.details.request.body.ok).toBe(true);
  });
});

describe("fit", () => {
  it("counts characters and never splits one", () => {
    expect(fitText("😀".repeat(5), 5)).toBe("😀".repeat(5));
    expect(fitText("a😀😀", 2)).toBe("a😀");
  });

  it("cuts a scope between two values", () => {
    expect(fitWords("read:users read:users_private", 20)).toBe("read:users");
    expect(fitWords("read:users write:users", 10)).toBe("read:users");
    expect(fitWords("x".repeat(30), 10)).toBe("");
  });

  /** Every kind of value, with `size` list entries and long strings to match. */
  const mixedValue = (size: number) => ({
    list: Array.from({ length: size }, (_, i) => ({
      i,
      text: "é😀\n".repeat(i),
    })),
    nested: { a: { b: { c: "x".repeat(size * 10) } }, none: null, yes: true },
    ["key".repeat(size)]: 1,
    __proto__key: "z",
    date: new Date(0),
    skipped: undefined,
  });

  function expectFits(value: unknown, max: number) {
    const json = fitJson(value, max)!;
    expect([...json].length, `max ${max}`).toBeLessThanOrEqual(max);
    JSON.parse(json);
  }

  it("stays valid JSON within every length", () => {
    const value = mixedValue(5);
    const full = JSON.stringify(value);
    const length = [...full].length;
    for (let max = 2; max < length; max++) expectFits(value, max);
    expect(fitJson(value, length)).toBe(full);
  });

  // Not every length: that takes seconds.
  it("stays valid JSON within short, sampled and almost full lengths", () => {
    const value = mixedValue(30);
    const full = JSON.stringify(value);
    const length = [...full].length;
    for (let max = 2; max < 100; max++) expectFits(value, max);
    for (let max = 100; max < length; max += 37) expectFits(value, max);
    for (let max = length - 10; max < length; max++) expectFits(value, max);
    expect(fitJson(value, length)).toBe(full);
  });

  it("handles many keys and deep nesting", () => {
    const wide = Object.fromEntries(
      Array.from({ length: 20_000 }, (_, i) => [`key${i}`, i]),
    );
    let deep: unknown = "x".repeat(5000);
    for (let i = 0; i < 500; i++) deep = { deep };
    const json = fitJson({ wide, deep, id: "kept" }, 2048)!;
    expect(json.length).toBeLessThanOrEqual(2048);
    expect(JSON.parse(json).id).toBe("kept");
  });
});
