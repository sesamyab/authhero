import {
  reencryptStoredSecrets,
  scanStoredSecrets,
  StoredSecretsError,
  type SecretColumnReport,
  type SecretRowProblem,
  type SecretsDatabase,
  type StoredSecretsOptions,
} from "authhero";
import {
  buildKeyRing,
  type WfpTenantEncryptionKeys,
  type WfpTenantEnv,
  type WfpTenantKeyVariables,
} from "./tenant-app";

export interface TenantSecretsSource {
  tenantId: string;
  database: SecretsDatabase;
  /** The values that the tenant's Worker has. */
  env: Pick<WfpTenantEnv, WfpTenantKeyVariables>;
  /** What the Worker's `encryptionKeys` returns, with `writeKeyId`. */
  encryptionKeys: WfpTenantEncryptionKeys;
}

/**
 * The options of `reencryptStoredSecrets` and `scanStoredSecrets` for a tenant
 * Worker, with the key ring that `createWfpTenantApp` builds from the same
 * values.
 */
export async function tenantSecretsOptions({
  tenantId,
  database,
  env,
  encryptionKeys,
}: TenantSecretsSource): Promise<
  StoredSecretsOptions & { inheritedFrom: string[] }
> {
  const { writeKeyId } = encryptionKeys;
  if (!writeKeyId) {
    throw new StoredSecretsError(
      "encryptionKeys has no writeKeyId: the Worker has to write with the new key first",
    );
  }
  const { ring } = await buildKeyRing(env, encryptionKeys);
  return {
    database,
    ring,
    keyId: writeKeyId,
    tenantId,
    inheritedFrom: [env.CONTROL_PLANE_TENANT_ID],
  };
}

export interface TenantSecretsCommandOptions extends TenantSecretsSource {
  /**
   * `--write`, `--encrypt-plaintext`, or `--scan` on its own. Without any, a dry
   * run.
   */
  args: string[];
  print?: (line: string) => void;
}

function printColumns(
  columns: SecretColumnReport[],
  print: (line: string) => void,
) {
  for (const report of columns) {
    print(`${report.table}.${report.column}: ${report.rows} row(s)`);
    for (const [key, count] of Object.entries(report.secretsByKey).sort()) {
      print(`  under key ${key}: ${count} secret(s)`);
    }
    if (report.plaintextSecrets > 0) {
      print(`  in plaintext: ${report.plaintextSecrets} secret(s)`);
    }
  }
}

function printProblems(
  problems: SecretRowProblem[],
  total: number,
  print: (line: string) => void,
) {
  if (total === 0) return;
  print(`Left as they are: ${total} row(s)`);
  for (const { table, column, row, problem } of problems) {
    print(`  ${table}.${column} ${JSON.stringify(row)}: ${problem}`);
  }
  if (problems.length < total) {
    print(`  … and ${total - problems.length} more`);
  }
}

/**
 * The command line around both functions. Prints counts, key ids and row ids,
 * and returns the exit code: 0 when everything is done or no stored value
 * needs the old keys, 2 when rows were left out or one does, 1 when it stopped.
 */
export async function runTenantSecretsCommand({
  args,
  print = console.log,
  ...source
}: TenantSecretsCommandOptions): Promise<0 | 1 | 2> {
  const has = (flag: string) => args.includes(flag);
  const scan = has("--scan");
  const write = has("--write");
  const encryptPlaintext = has("--encrypt-plaintext");
  try {
    const known = ["--scan", "--write", "--encrypt-plaintext"];
    if (args.some((arg) => !known.includes(arg))) {
      throw new StoredSecretsError(
        `Unknown argument. Use one of: ${known.join(", ")}`,
      );
    }
    if (scan && (write || encryptPlaintext)) {
      throw new StoredSecretsError("--scan can't be combined with the others");
    }
    const options = await tenantSecretsOptions(source);
    print(`Tenant: ${options.tenantId}, new key: ${options.keyId}`);

    if (scan) {
      print("Scan. Nothing is written.");
      const result = await scanStoredSecrets(options);
      printColumns(result.columns, print);
      printProblems(
        result.problems,
        result.columns.reduce((sum, column) => sum + column.problems, 0),
        print,
      );
      for (const reason of result.reasons) print(`  - ${reason}`);
      if (result.canRemoveOldKeys) {
        print("YES, on one condition: nothing stored here needs the old keys.");
        print(
          `The condition: the Worker itself already writes with ${options.keyId}. This scan can't see that. Save a client secret through the Worker, check that it is stored under ${options.keyId}, and scan again right before you remove an old key.`,
        );
      } else {
        print("NO: the old keys can't be removed.");
      }
      return result.canRemoveOldKeys ? 0 : 2;
    }

    print(write ? "WRITE" : "Dry run. Nothing is written.");
    const result = await reencryptStoredSecrets({
      ...options,
      write,
      encryptPlaintext,
    });
    printColumns(result.columns, print);
    const sum = (field: "rowsToWrite" | "rowsWritten" | "problems") =>
      result.columns.reduce((total, column) => total + column[field], 0);
    print(
      write
        ? `Rows written: ${sum("rowsWritten")}`
        : `Rows to write: ${sum("rowsToWrite")}`,
    );
    printProblems(result.problems, sum("problems"), print);
    if (write) print("Run --scan before you remove an old key.");
    return result.ok ? 0 : 2;
  } catch (error) {
    // Other errors come from a driver and could quote a statement's values.
    print(
      error instanceof StoredSecretsError
        ? `Stopped: ${error.message}`
        : `Stopped by an unexpected error (${error instanceof Error ? error.name : "unknown"}). A key that isn't base64 of 32 bytes and a failed database call end up here.`,
    );
    if (scan) print("NO: the old keys can't be removed.");
    return 1;
  }
}
