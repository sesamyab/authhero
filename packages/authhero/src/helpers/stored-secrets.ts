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

/** Where a run stopped. Holds row ids, no secrets. */
export interface SecretsCursor {
  table: string;
  column: string;
  after: string[];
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
  /** Whether everything was read and no row was left out. */
  ok: boolean;
  write: boolean;
  columns: SecretColumnReport[];
  /** The first 100. The columns have the full count. */
  problems: SecretRowProblem[];
  next?: SecretsCursor;
}

export interface ScanStoredSecretsResult {
  /** Only `true` if nothing in this database needs a key other than `keyId`. */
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
/** `prepare` takes three, `isKeyProven` one. */
const CALLS_BEFORE_WALK = 4;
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
  columns: string[];
  primaryKey: string[];
}

interface Run {
  options: StoredSecretsOptions;
  batchSize: number;
  tables: Table[];
  columns: PreparedColumn[];
}

async function readTables(database: SecretsDatabase): Promise<Table[]> {
  const [rows = []] = await database.batch([
    {
      sql: `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`,
      params: [],
    },
  ]);
  const names = rows
    .map((row) => String(row.name))
    // D1's and SQLite's own tables. D1 refuses to read the first kind.
    .filter((name) => !/^(_cf_|sqlite_)/.test(name));
  if (names.length === 0) return [];
  const infos = await database.batch(
    names.map((name) => ({
      sql: `PRAGMA table_info(${quote(name)})`,
      params: [],
    })),
  );
  return names.map((name, index) => {
    const info = infos[index] ?? [];
    return {
      name,
      columns: info.map((column) => String(column.name)),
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

  const tables = await readTables(database);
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
  if (operations.length > 0) {
    throw new StoredSecretsError("This is the database of a control plane");
  }
  const mixed = owners.filter((_, index) => foreign[index]?.length);
  if (mixed.length > 0) {
    throw new StoredSecretsError(
      `Rows of other tenants in: ${mixed.join(", ")}. Only a tenant's own database can be handled`,
    );
  }
  return { options, batchSize, tables, columns };
}

/**
 * Whether the Worker has stored at least one value that the new key opens. A
 * mistyped key would otherwise pass every check here, and leave rows behind
 * that the Worker can't read.
 */
async function isKeyProven({ options, columns }: Run): Promise<boolean> {
  const { database, ring, keyId } = options;
  const tag = `${ENCRYPTED_PREFIX}${keyId}:`;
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
          if (secret.startsWith(tag) && (await canDecrypt(secret, ring))) {
            opened = true;
          }
          return secret;
        });
      } catch {
        // Reported when the row is read.
      }
      if (opened) return true;
    }
  }
  return false;
}

interface Inspection {
  keys: string[];
  plaintext: number;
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
  const found: Inspection = { keys: [], plaintext: 0 };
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
): SqlStatement {
  const keys = primaryKey.map(quote).join(", ");
  const selected = primaryKey.map((key, index) => `${quote(key)} AS k${index}`);
  const start = after
    ? ` AND (${keys}) > (${after.map(() => "?").join(", ")})`
    : "";
  return {
    sql: `SELECT ${selected.join(", ")}, ${quote(column)} AS value FROM ${quote(table)} WHERE ${quote(column)} IS NOT NULL${start} ORDER BY ${keys} LIMIT ${batchSize}`,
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
  write: boolean;
  encryptPlaintext: boolean;
  /** Calls that are left. */
  maxCalls: number;
  resumeFrom?: SecretsCursor;
}

async function walk(run: Run, options: WalkOptions) {
  const { database } = run.options;
  const reports: SecretColumnReport[] = [];
  const problems: SecretRowProblem[] = [];
  const { resumeFrom } = options;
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
      secretsByKey: {},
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
          table: column.table,
          column: column.column,
          after: after ?? [],
        };
        return { reports, problems, next };
      }
      calls++;
      const [page = []] = await database.batch([
        pageStatement(column, after, run.batchSize),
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
  return { reports, problems, next: undefined };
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
  const run = await prepare(options);
  if (write && !(await isKeyProven(run))) {
    throw new StoredSecretsError(
      "Nothing in this database can be opened with the new key, so it can't be compared with the Worker's. Let the Worker write with it first, and save a client with a secret",
    );
  }
  const { reports, problems, next } = await walk(run, {
    write,
    encryptPlaintext,
    maxCalls: maxCalls - CALLS_BEFORE_WALK,
    resumeFrom,
  });
  return {
    ok: !next && reports.every((report) => report.problems === 0),
    write,
    columns: reports,
    problems,
    ...(next ? { next } : {}),
  };
}

/**
 * Looks for encrypted values in every column of every table. For the columns
 * with secrets, only those under another key count.
 */
async function sweep({ options, tables }: Run): Promise<string[]> {
  const prefix = literal(ENCRYPTED_PREFIX);
  const target = literal(`${ENCRYPTED_PREFIX}${options.keyId}:`);
  const reasons: string[] = [];
  for (const { name, columns } of tables) {
    const covered = (column: string) =>
      SECRET_COLUMNS.some(
        (secret) => secret.table === name && secret.column === column,
      );
    const counts = columns.map((column, index) => {
      const value = covered(column)
        ? `replace(${quote(column)}, ${target}, '')`
        : quote(column);
      return `sum(instr(CAST(${value} AS TEXT), ${prefix}) > 0) AS c${index}`;
    });
    // One statement per table, so nothing can move past it while it reads.
    let row: Record<string, unknown> | undefined;
    try {
      const [rows = []] = await options.database.batch([
        {
          sql: `SELECT count(*) AS total, ${counts.join(", ")} FROM ${quote(name)}`,
          params: [],
        },
      ]);
      row = rows[0];
    } catch {
      row = undefined;
    }
    if (!row || typeof row.total !== "number") {
      reasons.push(`${name}: the table could not be read`);
      continue;
    }
    for (const [index, column] of columns.entries()) {
      // `sum` is null for an empty table.
      const remaining = Number(row[`c${index}`] ?? 0);
      if (remaining === 0) continue;
      reasons.push(
        covered(column)
          ? `${name}.${column}: ${remaining} row(s) with a value under another key`
          : `${name}.${column}: ${remaining} row(s) with an encrypted value in a column that is not covered`,
      );
    }
  }
  return reasons;
}

/**
 * Says whether the keys other than `options.keyId` can be removed. Writes
 * nothing. Anything it doesn't know or can't read is a no, and so is a throw.
 *
 * It only knows this database: a backup of it can still need the old keys.
 */
export async function scanStoredSecrets(
  options: StoredSecretsOptions,
): Promise<ScanStoredSecretsResult> {
  const run = await prepare(options);
  const { reports, problems } = await walk(run, {
    write: false,
    encryptPlaintext: false,
    maxCalls: Infinity,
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
  return {
    canRemoveOldKeys: reasons.length === 0,
    reasons,
    columns: reports,
    problems,
  };
}
