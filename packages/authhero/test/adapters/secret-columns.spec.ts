import { describe, expect, it } from "vitest";
import { z } from "@hono/zod-openapi";
import {
  actionInsertSchema,
  actionVersionInsertSchema,
  authenticationMethodInsertSchema,
  clientInsertSchema,
  connectionInsertSchema,
  emailProviderSchema,
  hookCodeInsertSchema,
  migrationSourceInsertSchema,
  tenantSchema,
  type DataAdapters,
} from "@authhero/adapter-interfaces";
import {
  createEncryptedDataAdapter,
  SECRET_COLUMNS,
} from "../../src/adapters/createEncryptedDataAdapter";
import { loadEncryptionKey } from "../../src/utils/field-encryption";
import { b64Key, openDatabase } from "../fixtures-stored-secrets";

/**
 * Guards for code that works on stored rows, such as `reencryptStoredSecrets`:
 * it only knows the columns in SECRET_COLUMNS.
 */

/** A value with every field of a schema filled in, strings with a canary. */
function fill(schema: unknown): unknown {
  if (schema instanceof z.ZodObject) {
    return Object.fromEntries(
      Object.entries(schema.shape).map(([key, field]) => [key, fill(field)]),
    );
  }
  if (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodNullable ||
    schema instanceof z.ZodDefault
  ) {
    return fill(schema.unwrap());
  }
  if (schema instanceof z.ZodPipe) {
    // `preprocess` has its schema at the end, `transform` at the start.
    return fill(schema.in instanceof z.ZodTransform ? schema.out : schema.in);
  }
  if (schema instanceof z.ZodArray) return [fill(schema.element)];
  if (schema instanceof z.ZodRecord) return { key: fill(schema.valueType) };
  if (schema instanceof z.ZodUnion) return fill(schema.options[0]);
  if (schema instanceof z.ZodBoolean) return true;
  if (schema instanceof z.ZodNumber) return 1;
  return "canary";
}

/** The paths of encrypted values in what reaches the adapter below. */
function encryptedPaths(value: unknown, path: string[] = []): string[] {
  if (typeof value === "string") {
    return value.startsWith("enc:v1:") ? [path.join(".")] : [];
  }
  return value && typeof value === "object"
    ? Object.entries(value).flatMap(([key, item]) =>
        encryptedPaths(item, [...path, key]),
      )
    : [];
}

const SCHEMAS: Partial<Record<keyof DataAdapters, unknown>> = {
  clients: clientInsertSchema,
  connections: connectionInsertSchema,
  emailProviders: emailProviderSchema,
  authenticationMethods: authenticationMethodInsertSchema,
  migrationSources: migrationSourceInsertSchema,
  actions: actionInsertSchema,
  actionVersions: actionVersionInsertSchema,
  hookCode: hookCodeInsertSchema,
  tenants: tenantSchema,
};

describe("SECRET_COLUMNS", () => {
  it("has every adapter that the encrypted adapter wraps", async () => {
    const { data } = openDatabase();
    const wrapped = createEncryptedDataAdapter(
      data,
      await loadEncryptionKey(b64Key(1)),
    );
    const before = new Map<string, unknown>(Object.entries(data));
    const changed = Object.entries(wrapped)
      .filter(([name, adapter]) => adapter !== before.get(name))
      .map(([name]) => name);

    expect(changed.sort()).toEqual(
      [
        ...new Set(SECRET_COLUMNS.map((column) => column.adapter)),
        // Reads rows of `connections`, and has no table of its own.
        "clientConnections",
        "transaction",
      ].sort(),
    );
  });

  it("has every column that the encrypted adapter encrypts", async () => {
    const { data } = openDatabase();
    const key = await loadEncryptionKey(b64Key(1));

    for (const adapter of new Set(SECRET_COLUMNS.map((c) => c.adapter))) {
      expect(SCHEMAS[adapter], `a schema for ${adapter}`).toBeDefined();
      // Every method below only records what it is given.
      const received: unknown[] = [];
      const recorder = new Proxy(
        {},
        {
          get:
            () =>
            async (...args: unknown[]) => {
              received.push(...args);
              return {};
            },
        },
      );
      const wrapped = createEncryptedDataAdapter(
        { ...data, [adapter]: recorder },
        key,
      );
      const methods = new Map<string, unknown>(
        Object.entries(wrapped[adapter] ?? {}),
      );
      const update = methods.get("update") ?? methods.get("create");
      if (typeof update !== "function") throw new Error("no write method");
      const entity = fill(SCHEMAS[adapter]);
      const ids = methods.has("update") ? ["t", "id"] : ["t"];
      // These two have no id of their own.
      if (adapter === "emailProviders" || adapter === "tenants") ids.pop();
      await update(...ids, entity);

      const encrypted = received.flatMap((value) => encryptedPaths(value));
      const covered = SECRET_COLUMNS.filter((c) => c.adapter === adapter);
      const columns = encrypted.map((path) => path.split(".")[0]);
      expect([...new Set(columns)].sort(), adapter).toEqual(
        covered.map((c) => c.column).sort(),
      );

      // The stored form of the columns gets the same fields.
      const values = new Map<string, unknown>(Object.entries(entity ?? {}));
      const mapped: string[] = [];
      for (const { column, mapStored } of covered) {
        const value = values.get(column);
        const isText = typeof value === "string";
        const stored = await mapStored(
          isText ? value : JSON.stringify(value),
          async () => "enc:v1:x",
        );
        mapped.push(
          ...encryptedPaths(isText ? stored : JSON.parse(stored), [column]),
        );
      }
      expect(mapped.sort()).toEqual(encrypted.sort());
    }
  });
});
