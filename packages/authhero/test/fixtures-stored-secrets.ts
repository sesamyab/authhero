import type { DataAdapters } from "@authhero/adapter-interfaces";
import { getTestServer } from "../../drizzle/test/helpers/test-server";
import { createEncryptedDataAdapterWithKeyRing } from "../src/adapters";
import type {
  SecretsDatabase,
  SqlStatement,
} from "../src/helpers/stored-secrets";
import { loadEncryptionKey, type KeyRing } from "../src/utils/field-encryption";

export const TENANT = "acme";
export const CONTROL_PLANE = "control_plane";
export const NEW_KEY = "t-v1";
export const b64Key = (seed: number) =>
  Buffer.alloc(32, seed).toString("base64");

export const OWNERS = { tenantId: TENANT, inheritedFrom: [CONTROL_PLANE] };

/** The keys of a Worker that can read with the old keys and the new one. */
export async function makeRing(newKey = 3): Promise<KeyRing> {
  return {
    default: await loadEncryptionKey(b64Key(1)),
    keys: {
      cp: await loadEncryptionKey(b64Key(2)),
      [NEW_KEY]: await loadEncryptionKey(b64Key(newKey)),
    },
  };
}

/** A tenant's database: the migrations that a D1 of a tenant gets. */
export function openDatabase(controlPlane = false) {
  const { data, db } = getTestServer({ controlPlane });
  const sqlite = db.$client;
  const all = (sql: string, ...params: string[]) =>
    sqlite.prepare<string[], Record<string, unknown>>(sql).all(...params);
  const calls: SqlStatement[][] = [];
  /** Runs right before a call. */
  const hooks: { before?: (statements: SqlStatement[]) => void } = {};
  const database: SecretsDatabase = {
    // As D1: one transaction, at most 100 parameters and 100 columns each.
    async batch(statements) {
      hooks.before?.(statements);
      calls.push(statements);
      return sqlite.transaction(() =>
        statements.map(({ sql, params }) => {
          if (params.length > 100) throw new Error("too many SQL variables");
          if (sql.length > 100_000) throw new Error("statement too long");
          return all(sql, ...params);
        }),
      )();
    },
  };
  return { data, db, sqlite, all, database, calls, hooks };
}

export type TestDatabase = ReturnType<typeof openDatabase>;

/** The adapters as the Worker has them before or after it writes with the new key. */
export const worker = (data: DataAdapters, ring: KeyRing, writeNew: boolean) =>
  createEncryptedDataAdapterWithKeyRing(data, ring, {
    resolveEncryptKeyId: (tenantId) =>
      writeNew ? NEW_KEY : tenantId === CONTROL_PLANE ? "cp" : undefined,
  });

export async function createTenants(data: DataAdapters) {
  for (const id of [CONTROL_PLANE, TENANT]) {
    await data.tenants.create({
      id,
      friendly_name: id,
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "Sender",
    });
  }
}

/** Secrets of `tenantId` in every column that holds them. 16 in total. */
export async function saveSecrets(data: DataAdapters, tenantId: string) {
  const secret = (name: string) => `SECRET-${tenantId}-${name}`;
  await data.tenants.update(tenantId, {
    mfa: {
      factors: {
        sms: true,
        otp: false,
        email: false,
        push_notification: false,
        webauthn_roaming: false,
        webauthn_platform: false,
        recovery_code: false,
        duo: false,
      },
      twilio: { sid: "AC1", from: "+1", auth_token: secret("twilio") },
    },
  });
  await data.clients.create(tenantId, {
    client_id: `${tenantId}-client`,
    name: "Client",
    client_secret: secret("client"),
  });
  await data.connections.create(tenantId, {
    id: `${tenantId}-connection`,
    name: "social",
    strategy: "oauth2",
    options: {
      client_id: "public",
      client_secret: secret("connection"),
      app_secret: secret("app"),
      twilio_token: secret("twilio-token"),
      admin_access_token: secret("access"),
      admin_refresh_token: secret("refresh"),
      configuration: { client_secret: secret("nested") },
    },
  });
  await data.emailProviders.create(tenantId, {
    name: "ses",
    enabled: true,
    credentials: {
      accessKeyId: secret("ses-id"),
      secretAccessKey: secret("ses-key"),
      region: secret("region"),
    },
  });
  await data.authenticationMethods.create(tenantId, {
    user_id: "auth0|user",
    type: "totp",
    totp_secret: secret("totp"),
    confirmed: true,
  });
  await data.migrationSources!.create(tenantId, {
    name: "Source",
    provider: "auth0",
    connection: "Username-Password-Authentication",
    enabled: true,
    credentials: {
      domain: "example.auth0.com",
      client_id: "public",
      client_secret: secret("migration"),
    },
  });
  const action = await data.actions.create(tenantId, {
    name: "action",
    code: "",
    secrets: [{ name: "KEY", value: secret("action") }],
  });
  await data.actionVersions.create(tenantId, {
    action_id: action.id,
    code: "",
    deployed: true,
    secrets: [{ name: "KEY", value: secret("version") }],
  });
  await data.hookCode.create(tenantId, {
    code: "",
    secrets: { KEY: secret("hook") },
  });
}
export const SECRETS_PER_TENANT = 16;

/** Every row of every table, to see what a run changed. */
export function dump({ all }: TestDatabase) {
  const tables = all(
    `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`,
  ).map((row) => String(row.name));
  return Object.fromEntries(
    tables.map((table) => [
      table,
      all(`SELECT * FROM "${table.replaceAll('"', '""')}"`),
    ]),
  );
}

export const ciphertexts = (value: unknown) =>
  JSON.stringify(value).match(/enc:v1:[A-Za-z0-9_:=-]+/g) ?? [];
