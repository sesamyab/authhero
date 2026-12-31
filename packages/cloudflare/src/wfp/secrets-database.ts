import {
  StoredSecretsError,
  type SecretsDatabase,
  type SqlStatement,
} from "authhero";

interface D1SecretsStatement {
  bind(...values: unknown[]): D1SecretsStatement;
}

/** The part of a D1 binding that is used. A `D1Database` fits. */
export interface D1SecretsBinding {
  prepare(sql: string): D1SecretsStatement;
  batch(
    statements: D1SecretsStatement[],
  ): Promise<{ results?: Record<string, unknown>[] }[]>;
}

/** For code that runs in the tenant's Worker, or has its database bound. */
export function createD1SecretsDatabase(
  binding: D1SecretsBinding,
): SecretsDatabase {
  return {
    async batch(statements) {
      const results = await binding.batch(
        statements.map(({ sql, params }) =>
          binding.prepare(sql).bind(...params),
        ),
      );
      return results.map(({ results: rows }) => rows ?? []);
    },
  };
}

export interface D1HttpSecretsDatabaseOptions {
  accountId: string;
  databaseId: string;
  /** Needs D1 edit rights to write, and D1 read rights for the rest. */
  apiToken: string;
  fetch?: typeof fetch;
  /** Per call. Default 60 seconds. */
  timeoutMs?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * For code that runs elsewhere, over the D1 HTTP API. Only stored values pass
 * through it: ciphertext, and what is in plaintext already. Never a key.
 */
export function createD1HttpSecretsDatabase(
  options: D1HttpSecretsDatabaseOptions,
): SecretsDatabase {
  const { accountId, databaseId, apiToken, timeoutMs = 60_000 } = options;
  const fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/d1/database/${encodeURIComponent(databaseId)}/query`;

  return {
    async batch(statements: SqlStatement[]) {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ batch: statements }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      // The body of an error can repeat the statement, so only its status is
      // passed on.
      const body: unknown = await response.json().catch(() => null);
      const results = isRecord(body) ? body.result : undefined;
      if (
        !response.ok ||
        !isRecord(body) ||
        body.success !== true ||
        !Array.isArray(results) ||
        results.length !== statements.length
      ) {
        throw new StoredSecretsError(
          `The D1 API did not answer as expected (HTTP ${response.status})`,
        );
      }
      return results.map((result: unknown) => {
        if (
          !isRecord(result) ||
          result.success === false ||
          !Array.isArray(result.results)
        ) {
          throw new StoredSecretsError(
            "The D1 API reported a failed statement",
          );
        }
        return result.results.filter(isRecord);
      });
    },
  };
}
