import {
  SECRET_COLUMNS,
  type SecretColumn,
} from "../adapters/createEncryptedDataAdapter";
import {
  canDecrypt,
  decryptField,
  decryptFieldWithRing,
  ENCRYPTED_PREFIX,
  encryptFieldWithRing,
  isEncrypted,
  parseKeyId,
  type KeyRing,
} from "../utils/field-encryption";

/**
 * Encrypts the secrets that a tenant's own database holds under other keys
 * again, with the tenant's own key, and checks whether the other keys are still
 * needed.
 *
 * It works on the stored rows with SQL and not through the data adapters: those
 * decrypt, can't list every row, and can't compare a value before they replace
 * it. The columns come from `SECRET_COLUMNS`, which belongs to the encrypted
 * adapter.
 *
 * Nothing here returns or throws a secret, a stored value or a key.
 */

export interface SqlStatement {
  sql: string;
  params: string[];
}

/** SQLite or D1, whichever way the caller reaches it. */
export interface SecretsDatabase {
  /**
   * Runs the statements in order and returns the rows of each. At most
   * `batchSize` statements, with a handful of parameters each.
   */
  batch(statements: SqlStatement[]): Promise<Record<string, unknown>[][]>;
}

export interface StoredSecretsOptions {
  database: SecretsDatabase;
  /** Opens every stored secret: the old keys and the new one, as in the Worker. */
  ring: KeyRing;
  /** The id in `ring.keys` of the key that everything has to be under. */
  keyId: string;
  /** The tenant this database belongs to. Another database is refused. */
  tenantId: string;
  /** Tenants whose rows are synced into this database: the control plane's. */
  inheritedFrom?: string[];
  /** Rows per read and per write. Default 100. */
  batchSize?: number;
}

/** Where a run stopped, to pass on as it is. Holds row ids, no secrets. */
export interface SecretsCursor {
  /**
   * The mode, tenant, key ids and columns of the run. Another run doesn't take
   * the cursor: it would skip rows that were never handled its way.
   */
  run: string;
  /** `check`: it was still checking the new key, and has written nothing yet. */
  phase: "check" | "rows";
  table: string;
  column: string;
  after: string[];
  /** Rows that the run has left out so far. */
  problems: number;
}

export interface ReencryptStoredSecretsOptions extends StoredSecretsOptions {
  /** Without it, everything is read, encrypted and checked but not written. */
  write?: boolean;
  /** Also encrypt secrets that are stored in plaintext. */
  encryptPlaintext?: boolean;
  /**
   * Make at most this many calls of `database.batch`, for a caller with a limit.
   * A run that needs more returns `next`. At least 10.
   */
  maxCalls?: number;
  /** `next` of the run before. */
  resumeFrom?: SecretsCursor;
}

/**
 * - `unreadable`: broken JSON, an unknown key id, or a value its key can't open.
 * - `unexpected`: an encrypted value where AuthHero doesn't expect one.
 * - `not_rewritable`: writing the value back would change more than its secrets.
 * - `changed`: somebody saved the row during the run. The next run handles it.
 */
export interface SecretRowProblem {
  table: string;
  column: string;
  row: string[];
  problem: "unreadable" | "unexpected" | "not_rewritable" | "changed";
}

export interface SecretColumnReport {
  table: string;
  column: string;
  /** Rows with a value. */
  rows: number;
  /** Encrypted secrets as found, by key id. `(untagged)` is the default key. */
  secretsByKey: Record<string, number>;
  plaintextSecrets: number;
  /** Rows that a run with `write` would change, or did change. */
  rowsToWrite: number;
  rowsWritten: number;
  /** Rows left as they are. */
  problems: number;
}

export interface ReencryptStoredSecretsResult {
  /**
   * Whether everything was read and no row was left out, also in the parts
   * before this one. Always `false` while there is a `next`.
   */
  ok: boolean;
  write: boolean;
  /** Of this part only, when the run was resumed. */
  columns: SecretColumnReport[];
  /** The first 100. The columns have the full count. */
  problems: SecretRowProblem[];
  next?: SecretsCursor;
}

export interface ScanStoredSecretsResult {
  /**
   * Only `true` if nothing in this database needs a key other than `keyId` now.
   * It can't tell which key the Worker writes with: make sure that is the new
   * one, or the next row it saves needs an old key again.
   */
  canRemoveOldKeys: boolean;
  /** Why not. */
  reasons: string[];
  columns: SecretColumnReport[];
  problems: SecretRowProblem[];
}

/** The run was refused or stopped. The message never holds a secret or a key. */
export class StoredSecretsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoredSecretsError";
  }
}

const UNTAGGED = "(untagged)";
const MAX_LISTED_PROBLEMS = 100;
/** `prepare` takes three, `requireOpenedValue` one. */
const CALLS_BEFORE_WALK = 4;
/** Rows of a table that the scan reads per call. */
const SWEEP_PAGE = 2000;
const USER_KEYS_TABLE = "user_keys";
/** Only a control plane has rows in it. */
const TENANT_OPERATIONS_TABLE = "tenant_operations";

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** For SQL text. Only for constants and key ids, which are checked. */
const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;

/**
 * An id that isn't in the ring comes from stored data, so it is only shown when
 * it is too short to be a piece of a value: the shortest payload has 38
 * characters.
 */
function keyLabel(value: string, ring: KeyRing): string {
  const id = parseKeyId(value);
  if (!id) return UNTAGGED;
  const known = Object.hasOwn(ring.keys ?? {}, id);
  return known || /^[A-Za-z0-9_-]{1,32}$/.test(id) ? id : "(invalid key id)";
}

interface PreparedColumn extends SecretColumn {
  primaryKey: string[];
}

interface Table {
  name: string;
  /** The name to read the rowid by. Not set for a table without one. */
  rowid?: string;
  columns: string[];
  primaryKey: string[];
}

interface Run {
  options: StoredSecretsOptions;
  batchSize: number;
  /** As it was before anything else was read. */
  schema: string;
  tables: Table[];
  columns: PreparedColumn[];
}

/**
 * What `sqlite_master` holds. Its rowid and the root page are different after a
 * table was rebuilt, even if the definition is the same as before.
 */
async function readSchema(database: SecretsDatabase) {
  const [rows = []] = await database.batch([
    {
      sql: `SELECT rowid AS id, type, name, rootpage, sql FROM sqlite_master ORDER BY rowid`,
      params: [],
    },
  ]);
  const entries = rows
    .map(({ id, type, name, rootpage, sql }) => ({
      id,
      type,
      name: String(name),
      rootpage,
      sql: String(sql),
    }))
    // D1's and SQLite's own tables. D1 refuses to read the first kind.
    .filter(({ name }) => !/^(_cf_|sqlite_)/.test(name));
  return { entries, schema: JSON.stringify(entries) };
}

async function readTables(
  database: SecretsDatabase,
  entries: { type: unknown; name: string; sql: string }[],
): Promise<Table[]> {
  const found = entries
    .filter(({ type }) => type === "table")
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  if (found.length === 0) return [];
  const infos = await database.batch(
    found.map(({ name }) => ({
      // Unlike table_info, it also lists generated columns.
      sql: `PRAGMA table_xinfo(${quote(name)})`,
      params: [],
    })),
  );
  return found.map(({ name, sql }, index) => {
    const info = infos[index] ?? [];
    const columns = info.map((column) => String(column.name));
    const taken = new Set(columns.map((column) => column.toLowerCase()));
    return {
      name,
      columns,
      // A false match only means that the table is read in one go.
      rowid: /without\s+rowid/i.test(sql)
        ? undefined
        : ["rowid", "_rowid_", "oid"].find((alias) => !taken.has(alias)),
      primaryKey: info
        .filter((column) => Number(column.pk) > 0)
        .sort((a, b) => Number(a.pk) - Number(b.pk))
        .map((column) => String(column.name)),
    };
  });
}

/** Refuses a wrong configuration or database before any row is read. */
async function prepare(options: StoredSecretsOptions): Promise<Run> {
  const { database, ring, keyId, tenantId, inheritedFrom = [] } = options;
  const batchSize = options.batchSize ?? 100;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
    throw new StoredSecretsError("batchSize has to be from 1 to 1000");
  }
  const target = Object.hasOwn(ring.keys ?? {}, keyId) && ring.keys?.[keyId];
  if (!target) {
    throw new StoredSecretsError("The new key is not in the key ring");
  }

  // Also checks the key id. With the same key under two names, "under the new
  // key" would say nothing about the old one.
  const probe = await encryptFieldWithRing("probe", ring, keyId).catch(() => {
    throw new StoredSecretsError("The new key or its id is not valid");
  });
  const others = [
    ring.default,
    ...Object.entries(ring.keys ?? {}).flatMap(([id, key]) =>
      id === keyId ? [] : [key],
    ),
  ];
  for (const key of others) {
    const same = await decryptField(probe, key).then(
      () => true,
      () => false,
    );
    if (same) {
      throw new StoredSecretsError("The new key is the same as an old key");
    }
  }

  const { entries, schema } = await readSchema(database);
  const tables = await readTables(database, entries);
  const find = (name: string) => tables.find((table) => table.name === name);
  const columns = SECRET_COLUMNS.map((column) => {
    const table = find(column.table);
    if (!table?.columns.includes(column.column) || !table.primaryKey.length) {
      throw new StoredSecretsError(
        `${column.table}.${column.column} is missing: this is another database, or its migrations are behind`,
      );
    }
    return { ...column, primaryKey: table.primaryKey };
  });

  // The rows of a shared or a control plane database are not this tenant's to
  // encrypt: their own Worker couldn't read them any more.
  const expected = [tenantId, ...inheritedFrom];
  const owners = [...new Set(columns.map((column) => column.table))];
  const [own = [], operations = [], ...foreign] = await database.batch([
    { sql: `SELECT "id" FROM "tenants" WHERE "id" = ?`, params: [tenantId] },
    {
      sql: find(TENANT_OPERATIONS_TABLE)
        ? `SELECT 1 AS found FROM ${quote(TENANT_OPERATIONS_TABLE)} LIMIT 1`
        : `SELECT 1 AS found WHERE 0`,
      params: [],
    },
    ...owners.map((table) => {
      const owner = quote(table === "tenants" ? "id" : "tenant_id");
      return {
        sql: `SELECT 1 AS found FROM ${quote(table)} WHERE ${owner} NOT IN (${expected.map(() => "?").join(", ")}) LIMIT 1`,
        params: expected,
      };
    }),
  ]);
  if (own.length === 0) {
    throw new StoredSecretsError("The tenant is not in this database");
  }
  // One without operations passes here. A write still refuses it, because
  // nothing in it is under the tenant's own key, see `requireOpenedValue`.
  if (operations.length > 0) {
    throw new StoredSecretsError("This is the database of a control plane");
  }
  const mixed = owners.filter((_, index) => foreign[index]?.length);
  if (mixed.length > 0) {
    throw new StoredSecretsError(
      `Rows of other tenants in: ${mixed.join(", ")}. Only a tenant's own database can be handled`,
    );
  }
  return { options, batchSize, schema, tables, columns };
}

const tagOf = (keyId: string) => `${ENCRYPTED_PREFIX}${keyId}:`;

/**
 * Refuses a new key that opens nothing in the database. A mistyped key would
 * otherwise pass every check here, and leave rows behind that the Worker can't
 * read. That every other value under its id opens as well is checked per page,
 * see `refuseOtherKey`.
 */
async function requireOpenedValue({ options, columns }: Run): Promise<void> {
  const { database, ring, keyId } = options;
  const tag = tagOf(keyId);
  const samples = await database.batch(
    columns.map(({ table, column }) => ({
      sql: `SELECT ${quote(column)} AS value FROM ${quote(table)} WHERE instr(${quote(column)}, ${literal(tag)}) > 0 LIMIT 20`,
      params: [],
    })),
  );
  for (const [index, column] of columns.entries()) {
    for (const { value } of samples[index] ?? []) {
      if (typeof value !== "string") continue;
      let opened = false;
      try {
        await column.mapStored(value, async (secret) => {
          opened ||= secret.startsWith(tag) && (await canDecrypt(secret, ring));
          return secret;
        });
      } catch {
        // Reported when the row is read.
      }
      if (opened) return;
    }
  }
  throw new StoredSecretsError(
    "Nothing in this database can be opened with the new key, so it can't be compared with the Worker's. Let the Worker write with it first, and save a client with a secret",
  );
}

/**
 * Two keys were used under the new id, and nothing here tells which one the
 * Worker has. So one value that doesn't open is enough to stop.
 */
function refuseOtherKey(
  { table, column }: PreparedColumn,
  inspected: { row: string[]; otherKey: boolean }[],
) {
  const rows = inspected.filter(({ otherKey }) => otherKey);
  if (rows.length === 0) return;
  const ids = rows.slice(0, 10).map(({ row }) => JSON.stringify(row));
  throw new StoredSecretsError(
    `${table}.${column} has values under the id of the new key that this key doesn't open, in ${rows.length} row(s) of one page: ${ids.join(", ")}. Make sure that this is the key the Worker has, then enter those secrets again. This page and the ones after it were not written`,
  );
}

interface Inspection {
  keys: string[];
  plaintext: number;
  /** It has a value under the id of the new key that this key doesn't open. */
  otherKey: boolean;
  problem?: SecretRowProblem["problem"];
  /** The value to store instead, checked. Not set when nothing has to change. */
  next?: string;
}

async function inspect(
  column: SecretColumn,
  stored: unknown,
  { ring, keyId }: StoredSecretsOptions,
  encryptPlaintext: boolean,
): Promise<Inspection> {
  const found: Inspection = { keys: [], plaintext: 0, otherKey: false };
  if (typeof stored !== "string") return { ...found, problem: "unreadable" };
  const isTarget = (value: string) => parseKeyId(value) === keyId;

  let needsWrite = false;
  let unreadable = false;
  let nested = false;
  try {
    const opened = await column.mapStored(stored, async (value) => {
      if (!isEncrypted(value)) {
        found.plaintext++;
        needsWrite ||= encryptPlaintext;
        return value;
      }
      found.keys.push(keyLabel(value, ring));
      needsWrite ||= !isTarget(value);
      try {
        const secret = await decryptFieldWithRing(value, ring);
        // Encrypted twice: the inner value would still need its key.
        nested ||= isEncrypted(secret);
        return secret;
      } catch {
        unreadable = true;
        found.otherKey ||= isTarget(value);
        return "";
      }
    });
    if (unreadable) return { ...found, problem: "unreadable" };

    // One in another field, in a repeated name, or spelled in another way.
    const total = stored.split(ENCRYPTED_PREFIX).length - 1;
    if (nested || total !== found.keys.length) {
      return { ...found, problem: "unexpected" };
    }
    if (!needsWrite) return found;

    // Numbers and spelling that JSON.parse doesn't keep.
    const same = await column.mapStored(stored, async (value) => value);
    if (same !== stored) return { ...found, problem: "not_rewritable" };

    const next = await column.mapStored(stored, async (value) => {
      if (isEncrypted(value) ? isTarget(value) : !encryptPlaintext) {
        return value;
      }
      return encryptFieldWithRing(
        await decryptFieldWithRing(value, ring),
        ring,
        keyId,
      );
    });
    let wrongKey = false;
    const reopened = await column.mapStored(next, async (value) => {
      wrongKey ||= isEncrypted(value) ? !isTarget(value) : encryptPlaintext;
      return decryptFieldWithRing(value, ring);
    });
    // Also catches a plaintext that decryption wouldn't return unchanged, such
    // as one that starts with a byte order mark.
    if (wrongKey || reopened !== opened) {
      return { ...found, problem: "not_rewritable" };
    }
    return { ...found, next };
  } catch {
    // The cause is left out: a JSON error can quote the value.
    return { ...found, problem: "unreadable" };
  }
}

function pageStatement(
  { table, column, primaryKey }: PreparedColumn,
  after: string[] | undefined,
  batchSize: number,
  /** Only rows that can have this text in the value. */
  containing?: string,
): SqlStatement {
  const keys = primaryKey.map(quote).join(", ");
  const selected = primaryKey.map((key, index) => `${quote(key)} AS k${index}`);
  const start = after
    ? ` AND (${keys}) > (${after.map(() => "?").join(", ")})`
    : "";
  // JSON can spell the text with escapes, so every value with one is read too.
  const filter = containing
    ? ` AND (instr(${quote(column)}, ${literal(containing)}) > 0 OR instr(${quote(column)}, '\\') > 0)`
    : "";
  return {
    sql: `SELECT ${selected.join(", ")}, ${quote(column)} AS value FROM ${quote(table)} WHERE ${quote(column)} IS NOT NULL${start}${filter} ORDER BY ${keys} LIMIT ${batchSize}`,
    params: after ?? [],
  };
}

/** Compares the whole stored value, so a write of somebody else is never lost. */
function updateStatement(
  { table, column, primaryKey }: PreparedColumn,
  row: string[],
  stored: string,
  next: string,
): SqlStatement {
  const matches = [...primaryKey, column].map((name) => `${quote(name)} = ?`);
  return {
    sql: `UPDATE ${quote(table)} SET ${quote(column)} = ? WHERE ${matches.join(" AND ")} RETURNING 1 AS written`,
    params: [next, ...row, stored],
  };
}

interface WalkOptions {
  /** `check` only reads the rows that can have a value under the new key's id. */
  phase: SecretsCursor["phase"];
  /** Whether a value under that id that doesn't open stops the run. */
  refuseOtherKey: boolean;
  write: boolean;
  encryptPlaintext: boolean;
  /** Calls that are left. */
  maxCalls: number;
  /** For the cursor, see `cursorRun`. */
  run: string;
  resumeFrom?: SecretsCursor;
}

/** Everything that decides what a run does with a row, as text. */
const cursorRun = (
  { ring, keyId, tenantId }: StoredSecretsOptions,
  write: boolean,
  encryptPlaintext: boolean,
) =>
  JSON.stringify({
    write,
    encryptPlaintext,
    tenantId,
    keyId,
    keys: Object.keys(ring.keys ?? {}).sort(),
    columns: SECRET_COLUMNS.map(({ table, column }) => `${table}.${column}`),
  });

/** A cursor comes back from outside, so its type says nothing here. */
function checkCursor(cursor: SecretsCursor, run: string, write: boolean) {
  const { phase, problems, after } = cursor;
  if (
    cursor.run !== run ||
    !(phase === "rows" || (phase === "check" && write)) ||
    !Number.isSafeInteger(problems) ||
    problems < 0 ||
    !Array.isArray(after) ||
    !after.every((key) => typeof key === "string")
  ) {
    throw new StoredSecretsError(
      "resumeFrom is not from a run with the same options. Start again without it",
    );
  }
}

const countProblems = (reports: SecretColumnReport[]) =>
  reports.reduce((sum, report) => sum + report.problems, 0);

async function walk(run: Run, options: WalkOptions) {
  const { database } = run.options;
  const reports: SecretColumnReport[] = [];
  const problems: SecretRowProblem[] = [];
  const { phase, resumeFrom } = options;
  const containing = phase === "check" ? tagOf(run.options.keyId) : undefined;
  let calls = 0;

  let first = 0;
  if (resumeFrom) {
    first = run.columns.findIndex(
      ({ table, column }) =>
        table === resumeFrom.table && column === resumeFrom.column,
    );
    const { length } = run.columns[first]?.primaryKey ?? [];
    // An empty `after` is the start of the column.
    if (
      first === -1 ||
      (resumeFrom.after.length > 0 && resumeFrom.after.length !== length)
    ) {
      throw new StoredSecretsError("resumeFrom doesn't fit this database");
    }
  }

  for (const column of run.columns.slice(first)) {
    const report: SecretColumnReport = {
      table: column.table,
      column: column.column,
      rows: 0,
      // A key id can be `constructor`, which `{}` already has.
      secretsByKey: Object.create(null),
      plaintextSecrets: 0,
      rowsToWrite: 0,
      rowsWritten: 0,
      problems: 0,
    };
    reports.push(report);
    const addProblem = (
      row: string[],
      problem: SecretRowProblem["problem"],
    ) => {
      report.problems++;
      if (problems.length < MAX_LISTED_PROBLEMS) {
        problems.push({
          table: column.table,
          column: column.column,
          row,
          problem,
        });
      }
    };

    let after =
      column === run.columns[first] && resumeFrom?.after.length
        ? resumeFrom.after
        : undefined;
    for (;;) {
      // A page takes one call to read and one to write.
      if (calls + (options.write ? 2 : 1) > options.maxCalls) {
        const next: SecretsCursor = {
          run: options.run,
          phase,
          table: column.table,
          column: column.column,
          after: after ?? [],
          problems: (resumeFrom?.problems ?? 0) + countProblems(reports),
        };
        return { reports, problems, calls, next };
      }
      calls++;
      const [page = []] = await database.batch([
        pageStatement(column, after, run.batchSize, containing),
      ]);
      const inspected = await Promise.all(
        page.map(async (values) => ({
          row: column.primaryKey.map((_, index) => String(values[`k${index}`])),
          stored: values.value,
          ...(await inspect(
            column,
            values.value,
            run.options,
            options.encryptPlaintext,
          )),
        })),
      );

      // Before this page is written: one can turn up during the run.
      if (options.refuseOtherKey) refuseOtherKey(column, inspected);

      const updates: { row: string[]; statement: SqlStatement }[] = [];
      for (const { row, stored, keys, plaintext, problem, next } of inspected) {
        report.rows++;
        report.plaintextSecrets += plaintext;
        for (const key of keys) {
          report.secretsByKey[key] = (report.secretsByKey[key] ?? 0) + 1;
        }
        if (problem) addProblem(row, problem);
        if (next !== undefined && typeof stored === "string") {
          report.rowsToWrite++;
          updates.push({
            row,
            statement: updateStatement(column, row, stored, next),
          });
        }
      }
      if (options.write && updates.length > 0) {
        calls++;
        const results = await database.batch(
          updates.map(({ statement }) => statement),
        );
        for (const [index, { row }] of updates.entries()) {
          if (results[index]?.length) report.rowsWritten++;
          else addProblem(row, "changed");
        }
      }

      if (page.length < run.batchSize) break;
      after = inspected.at(-1)?.row;
    }
  }
  return { reports, problems, calls, next: undefined };
}

/**
 * Encrypts every stored secret that is under another key again, with
 * `options.keyId`. A dry run unless `write` is set.
 *
 * Safe next to a live Worker, and to stop and repeat: each row is one update
 * that only applies if the stored value is still the one that was read. Rows
 * that are done are skipped. Nothing but the secret column changes, also not
 * `updated_at`, since the secrets stay the same.
 *
 * With `write`, every value under the id of the new key is opened first, and one
 * that this key doesn't open refuses the run.
 *
 * A run says nothing about whether the old keys can go: use `scanStoredSecrets`.
 */
export async function reencryptStoredSecrets(
  options: ReencryptStoredSecretsOptions,
): Promise<ReencryptStoredSecretsResult> {
  const {
    write = false,
    encryptPlaintext = false,
    maxCalls = Infinity,
    resumeFrom,
  } = options;
  if (!(maxCalls >= 10)) {
    throw new StoredSecretsError("maxCalls has to be at least 10");
  }
  const cursorOf = cursorRun(options, write, encryptPlaintext);
  if (resumeFrom) checkCursor(resumeFrom, cursorOf, write);
  const run = await prepare(options);
  let callsLeft = maxCalls - CALLS_BEFORE_WALK;
  let rowsFrom = resumeFrom;
  if (write) {
    await requireOpenedValue(run);
    if (resumeFrom?.phase !== "rows") {
      const check = await walk(run, {
        phase: "check",
        refuseOtherKey: true,
        write: false,
        encryptPlaintext: false,
        maxCalls: callsLeft,
        run: cursorOf,
        resumeFrom,
      });
      if (check.next) {
        // Its problems are counted when the rows are read.
        const next = { ...check.next, problems: 0 };
        return { ok: false, write, columns: [], problems: [], next };
      }
      callsLeft -= check.calls;
      rowsFrom = undefined;
    }
  }
  const { reports, problems, next } = await walk(run, {
    phase: "rows",
    refuseOtherKey: write,
    write,
    encryptPlaintext,
    maxCalls: callsLeft,
    run: cursorOf,
    resumeFrom: rowsFrom,
  });
  const left = (rowsFrom?.problems ?? 0) + countProblems(reports);
  return {
    ok: !next && left === 0,
    write,
    columns: reports,
    problems,
    ...(next ? { next } : {}),
  };
}

const isCovered = (table: string, column: string) =>
  SECRET_COLUMNS.some(
    (secret) => secret.table === table && secret.column === column,
  );

/** Rows per column with an encrypted value, or null if a page can't be read. */
async function countEncrypted(
  database: SecretsDatabase,
  { name, rowid }: Table,
  columns: string[],
): Promise<number[] | null> {
  const prefix = literal(ENCRYPTED_PREFIX);
  // Names of our own, so no column can have the same name as the rowid.
  const selected = columns.map(
    (column, index) => `${quote(column)} AS v${index}`,
  );
  const sums = columns.map(
    (_, index) =>
      `sum(instr(CAST(v${index} AS TEXT), ${prefix}) > 0) AS c${index}`,
  );
  const totals = columns.map(() => 0);
  let after: string | undefined;
  for (;;) {
    let row: Record<string, unknown> | undefined;
    try {
      const page = rowid
        ? `(SELECT ${rowid} AS id, ${selected.join(", ")} FROM ${quote(name)}${after === undefined ? "" : ` WHERE ${rowid} > CAST(? AS INTEGER)`} ORDER BY ${rowid} LIMIT ${SWEEP_PAGE})`
        : `(SELECT ${selected.join(", ")} FROM ${quote(name)})`;
      const last = rowid ? "max(id)" : "NULL";
      const [rows = []] = await database.batch([
        {
          // The rowid as text: it can be larger than a number holds.
          sql: `SELECT count(*) AS total, CAST(${last} AS TEXT) AS last, ${sums.join(", ")} FROM ${page}`,
          params: after === undefined ? [] : [after],
        },
      ]);
      row = rows[0];
    } catch {
      return null;
    }
    if (typeof row?.total !== "number") return null;
    for (const index of totals.keys()) {
      // `sum` is null without rows.
      totals[index] = (totals[index] ?? 0) + Number(row[`c${index}`] ?? 0);
    }
    if (!rowid || row.total < SWEEP_PAGE) return totals;
    if (typeof row.last !== "string" || row.last === after) return null;
    after = row.last;
  }
}

/**
 * Looks for encrypted values in every column of every table. For the columns
 * with secrets, only those under another key count.
 */
async function sweep({ options, tables, columns }: Run): Promise<string[]> {
  const { database, keyId } = options;
  const reasons: string[] = [];
  for (const table of tables) {
    const { name } = table;
    const others = table.columns.filter((column) => !isCovered(name, column));
    if (others.length === 0) continue;
    const counts = await countEncrypted(database, table, others);
    if (!counts) {
      reasons.push(`${name}: the table could not be read`);
      continue;
    }
    for (const [index, column] of others.entries()) {
      const count = counts[index] ?? 0;
      if (count > 0) {
        reasons.push(
          `${name}.${column}: ${count} row(s) with an encrypted value in a column that is not covered`,
        );
      }
    }
  }

  // Last, and one statement per column, so nothing can move past it while it
  // reads.
  for (const { table, column } of columns) {
    const value = `replace(${quote(column)}, ${literal(tagOf(keyId))}, '')`;
    let total: unknown;
    try {
      const [rows = []] = await database.batch([
        {
          sql: `SELECT count(*) AS total FROM ${quote(table)} WHERE instr(CAST(${value} AS TEXT), ${literal(ENCRYPTED_PREFIX)}) > 0`,
          params: [],
        },
      ]);
      total = rows[0]?.total;
    } catch {
      total = undefined;
    }
    if (typeof total !== "number") {
      reasons.push(`${table}.${column}: the column could not be read`);
    } else if (total > 0) {
      reasons.push(
        `${table}.${column}: ${total} row(s) with a value under another key`,
      );
    }
  }
  return reasons;
}

/**
 * Says whether the keys other than `options.keyId` can be removed. Writes
 * nothing. Anything it doesn't know or can't read is a no, and so is a throw.
 *
 * It only knows what is stored in this database now. A backup of it can still
 * need the old keys, and it can't see which key the Worker writes with.
 */
export async function scanStoredSecrets(
  options: StoredSecretsOptions,
): Promise<ScanStoredSecretsResult> {
  const run = await prepare(options);
  const { reports, problems } = await walk(run, {
    phase: "rows",
    refuseOtherKey: false,
    write: false,
    encryptPlaintext: false,
    maxCalls: Infinity,
    run: "scan",
  });

  const reasons: string[] = [];
  for (const { table, column, secretsByKey, problems: count } of reports) {
    for (const [key, secrets] of Object.entries(secretsByKey)) {
      if (key !== options.keyId) {
        reasons.push(
          `${table}.${column}: ${secrets} secret(s) under key ${key}`,
        );
      }
    }
    if (count > 0) {
      reasons.push(
        `${table}.${column}: ${count} row(s) that can't be read or have an unexpected value`,
      );
    }
  }
  // After the rows, so it also finds what was written back in the meantime.
  reasons.push(...(await sweep(run)));

  // Wrapped under keys derived from ENCRYPTION_KEY, which this can't tell apart
  // from a provider of the host's own.
  if (run.tables.some((table) => table.name === USER_KEYS_TABLE)) {
    const [rows = []] = await options.database.batch([
      {
        sql: `SELECT count(*) AS total FROM ${quote(USER_KEYS_TABLE)}`,
        params: [],
      },
    ]);
    const total = rows[0]?.total;
    if (total !== 0) {
      reasons.push(
        `${USER_KEYS_TABLE}: ${typeof total === "number" ? total : "an unknown number of"} user key(s), which can depend on ENCRYPTION_KEY and can't be wrapped again yet`,
      );
    }
  }

  // Last of all. Rebuilding a table gives its rows new rowids, so one can move
  // behind the page that is read, and a new table or column isn't read at all.
  if ((await readSchema(options.database)).schema !== run.schema) {
    reasons.push(
      "the tables were changed during the scan: run it again when no migration is running",
    );
  }
  return {
    canRemoveOldKeys: reasons.length === 0,
    reasons,
    columns: reports,
    problems,
  };
}
