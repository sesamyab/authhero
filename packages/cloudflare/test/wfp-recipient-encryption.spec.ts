import { describe, it, expect, beforeEach, vi } from "vitest";
import { Kysely, SqliteDialect } from "kysely";
import SQLite from "better-sqlite3";
import createAdapters, {
  Database,
  migrateToLatest,
} from "@authhero/kysely-adapter";
import type { DataAdapters } from "@authhero/adapter-interfaces";
import {
  canDecrypt,
  createEncryptedDataAdapterWithKeyRing,
  loadEncryptionKey,
  parseKeyId,
  type KeyRing,
} from "authhero";
import {
  getConfigSyncStatus,
  verifyTenantConfig,
  type RecipientEncryption,
  type SyncConfigOptions,
} from "@authhero/multi-tenancy";
import {
  createDispatchSyncConfig,
  createDispatchSyncDefaults,
  createWfpTenantApp,
} from "../src/wfp";

const CP = "control_plane";
const SECRETS = {
  google: "google-client-secret",
  action: "action-secret-value",
  hook: "hook-secret-value",
  email: "email-api-key",
  signing: "api-signing-secret",
};
const APPLY: SyncConfigOptions = { dryRun: false, force: false };
const DRY_RUN: SyncConfigOptions = { dryRun: true, force: false };

const b64Key = (seed: number) => Buffer.alloc(32, seed).toString("base64");

const connect = (database: SQLite.Database) =>
  new Kysely<Database>({ dialect: new SqliteDialect({ database }) });

/** The migrated schema, made once: the migrations take most of a test. */
let schema: Promise<Buffer> | undefined;
async function migratedSchema() {
  const sqlite = new SQLite(":memory:");
  await migrateToLatest(connect(sqlite), false);
  return sqlite.serialize();
}

async function makeAdapters(): Promise<DataAdapters> {
  const sqlite = new SQLite(await (schema ??= migratedSchema()));
  sqlite.pragma("foreign_keys = ON");
  return createAdapters(connect(sqlite));
}

const tenantRow = (id: string) => ({
  id,
  friendly_name: id,
  audience: "https://example.com",
  sender_email: "login@example.com",
  sender_name: "Sender",
});

function ciphertextsIn(value: unknown): string[] {
  if (typeof value === "string") {
    return value.startsWith("enc:v1:") ? [value] : [];
  }
  return value && typeof value === "object"
    ? Object.values(value).flatMap(ciphertextsIn)
    : [];
}

/** A tenant worker with a database of its own and only its own keys. */
async function createTenantWorker(tenantId: string) {
  const raw = await makeAdapters();
  await raw.tenants.create(tenantRow(tenantId));
  const state: {
    encryptionKey: string;
    keys: Record<string, string>;
    writeKeyId?: string;
    controlPlaneKey?: string;
    /** A worker from before the encrypted pushes. */
    old: boolean;
  } = { encryptionKey: b64Key(1), keys: {}, old: false };
  const pushes: Array<{ path: string; body: string }> = [];

  return {
    raw,
    state,
    pushes,
    ring: async (): Promise<KeyRing> => {
      const keys: Record<string, CryptoKey> = {};
      for (const [id, key] of Object.entries(state.keys)) {
        keys[id] = await loadEncryptionKey(key);
      }
      return { default: await loadEncryptionKey(state.encryptionKey), keys };
    },
    async fetch(url: Request | string, init?: RequestInit) {
      const request = new Request(url, init);
      const path = new URL(request.url).pathname;
      pushes.push({ path, body: await request.clone().text() });
      if (state.old && path.endsWith("/encrypted")) {
        return new Response("Not Found", { status: 404 });
      }
      // A fresh app per request, as after a deploy with new keys.
      const app = createWfpTenantApp({
        createDataAdapter: () => raw,
        encryptionKeys: () => ({
          keys: state.keys,
          writeKeyId: state.writeKeyId,
        }),
      });
      return app.fetch(
        request,
        {
          AUTH_DB: {},
          ENCRYPTION_KEY: state.encryptionKey,
          ISSUER: `https://${tenantId}.tokens.example.com/`,
          CONTROL_PLANE_TENANT_ID: CP,
          CONTROL_PLANE_ISSUER: "https://controlplane.example.com/",
          WFP_INTERNAL_SYNC_SECRET: "push-secret",
          ...(state.controlPlaneKey
            ? { CONTROL_PLANE_ENCRYPTION_KEY: state.controlPlaneKey }
            : {}),
        },
        { waitUntil() {}, passThroughOnException() {}, props: {} },
      );
    },
  };
}

type TenantWorker = Awaited<ReturnType<typeof createTenantWorker>>;

describe("secrets encrypted for the recipient tenant", () => {
  let cp: DataAdapters;
  let encryptedCp: DataAdapters;
  let sourceKeyRing: KeyRing;
  let acme: TenantWorker;
  let globex: TenantWorker;
  let recipientKeys: Record<string, { id: string; key: string } | undefined>;
  let recipientEncryption: RecipientEncryption;

  beforeEach(async () => {
    cp = await makeAdapters();
    sourceKeyRing = {
      default: await loadEncryptionKey(b64Key(9)),
      keys: { cp: await loadEncryptionKey(b64Key(8)) },
    };
    encryptedCp = createEncryptedDataAdapterWithKeyRing(cp, sourceKeyRing, {
      resolveEncryptKeyId: (id) => (id === CP ? "cp" : undefined),
    });
    await cp.tenants.create(tenantRow(CP));
    for (const id of ["acme", "globex"]) {
      await cp.tenants.create({
        ...tenantRow(id),
        deployment_type: "wfp",
        config_sync: "synced",
      });
    }

    await encryptedCp.connections.create(CP, {
      id: "google",
      name: "google",
      strategy: "google-oauth2",
      options: { client_id: "client", client_secret: SECRETS.google },
      scope: "shared",
    });
    await encryptedCp.actions.create(CP, {
      name: "enrich",
      code: "exports.onExecutePostLogin = async () => {};",
      scope: "shared",
      secrets: [{ name: "KEY", value: SECRETS.action }],
    });
    const code = await encryptedCp.hookCode.create(CP, {
      code: "exports.onExecutePostLogin = async () => {};",
      secrets: { KEY: SECRETS.hook },
    });
    await encryptedCp.hooks.create(CP, {
      trigger_id: "post-user-login",
      code_id: code.id,
      enabled: true,
      synchronous: false,
      scope: "shared",
      metadata: { inheritable: true },
    });
    await encryptedCp.emailProviders.create(CP, {
      name: "resend",
      enabled: true,
      credentials: { api_key: SECRETS.email },
      scope: "shared",
      override: "none",
    });

    await encryptedCp.resourceServers.create(CP, {
      identifier: "https://api.example.com",
      name: "API",
      signing_alg: "HS256",
      signing_secret: SECRETS.signing,
      is_system: true,
      scope: "shared",
    });

    acme = await createTenantWorker("acme");
    globex = await createTenantWorker("globex");
    acme.state.keys = { a1: b64Key(11) };
    globex.state.keys = { g1: b64Key(21) };
    recipientKeys = {
      acme: { id: "a1", key: b64Key(11) },
      globex: { id: "g1", key: b64Key(21) },
    };
    recipientEncryption = {
      sourceKeyRing,
      getRecipientKey: async (tenantId) => {
        const own = recipientKeys[tenantId];
        return own && { id: own.id, key: await loadEncryptionKey(own.key) };
      },
    };
  });

  const dispatcher = {
    get: (script: string) => (script === "tenant-acme-auth" ? acme : globex),
  };
  const common = {
    dispatcher,
    internalSecret: "push-secret",
    controlPlaneTenantId: CP,
  };
  const syncConfig = (tenantId: string, options = APPLY) =>
    createDispatchSyncConfig({
      ...common,
      controlPlaneAdapters: cp,
      recipientEncryption,
    })(tenantId, options);
  const syncDefaults = (tenantId: string, adapters = encryptedCp) =>
    createDispatchSyncDefaults({
      ...common,
      controlPlaneAdapters: adapters,
      recipientEncryption,
    })(tenantId);

  /** The four secrets as `worker` stores them under `tenantId`. */
  async function storedSecrets(worker: TenantWorker, tenantId: string) {
    const { connections } = await worker.raw.connections.list(tenantId);
    const { actions } = await worker.raw.actions.list(tenantId);
    const { hooks } = await worker.raw.hooks.list(tenantId);
    const codeId = hooks.flatMap((h) => ("code_id" in h ? [h.code_id] : []))[0];
    const code = codeId && (await worker.raw.hookCode.get(tenantId, codeId));
    // Defaults carry only the code a shared hook runs, so no action there.
    return ciphertextsIn([
      connections,
      actions,
      code,
      await worker.raw.emailProviders.get(tenantId),
    ]);
  }

  async function expectReadable(
    worker: TenantWorker,
    tenantId: string,
    keyId: string,
    count: number,
  ) {
    const stored = await storedSecrets(worker, tenantId);
    expect(stored).toHaveLength(count);
    for (const value of stored) {
      expect(parseKeyId(value)).toBe(keyId);
      expect(await canDecrypt(value, await worker.ring())).toBe(true);
    }
  }

  async function expectOnlyReadableBy(
    body: string,
    reader: TenantWorker,
    other: TenantWorker,
    count: number,
  ) {
    for (const secret of Object.values(SECRETS)) {
      expect(body).not.toContain(secret);
    }
    const sent = ciphertextsIn(JSON.parse(body));
    expect(sent).toHaveLength(count);
    for (const value of sent) {
      expect(await canDecrypt(value, await reader.ring())).toBe(true);
      expect(await canDecrypt(value, await other.ring())).toBe(false);
      expect(await canDecrypt(value, sourceKeyRing)).toBe(false);
    }
  }

  describe("sync-config", () => {
    it("gives two tenants the same secrets, each readable by itself only", async () => {
      expect((await syncConfig("acme")).status).toBe("applied");
      expect((await syncConfig("globex")).status).toBe("applied");

      await expectOnlyReadableBy(acme.pushes[0]!.body, acme, globex, 4);
      await expectOnlyReadableBy(globex.pushes[0]!.body, globex, acme, 4);
      await expectReadable(acme, "acme", "a1", 4);
      await expectReadable(globex, "globex", "g1", 4);

      const own = createEncryptedDataAdapterWithKeyRing(
        acme.raw,
        await acme.ring(),
      );
      const [connection] = (await own.connections.list("acme")).connections;
      expect(connection?.options?.client_secret).toBe(SECRETS.google);
      const provider = await own.emailProviders.get("acme");
      expect(provider?.credentials).toEqual({ api_key: SECRETS.email });
    });

    it("is refused by another tenant's worker before anything is written", async () => {
      await syncConfig("acme");
      const { path, body } = acme.pushes[0]!;
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await globex.fetch(`https://tenant.internal${path}`, {
        method: "POST",
        headers: { authorization: "Bearer push-secret" },
        body: JSON.stringify({ ...JSON.parse(body), tenantId: "globex" }),
      });
      spy.mockRestore();

      expect(response.status).toBe(422);
      expect(await response.text()).toContain("a1");
      expect(await storedSecrets(globex, "globex")).toEqual([]);
    });

    it("reports no change when nothing changed", async () => {
      const first = await syncConfig("acme");
      const before = await storedSecrets(acme, "acme");

      const second = await syncConfig("acme");
      expect(second).toMatchObject({ status: "up-to-date", hash: first.hash });
      // The nonces are random, so the push itself differs.
      expect(acme.pushes[1]!.body).not.toBe(acme.pushes[0]!.body);

      for (const options of [DRY_RUN, { dryRun: false, force: true }]) {
        const result = await syncConfig("acme", options);
        expect(result.changes).toEqual([]);
        expect(result.hash).toBe(first.hash);
      }
      expect(await storedSecrets(acme, "acme")).toEqual(before);
    });

    it("passes verify, and agrees with the status on the hash", async () => {
      const deps = {
        adapters: cp,
        controlPlaneTenantId: CP,
        recipientKeyId: async (id: string) => recipientKeys[id]?.id,
        syncConfig,
      };
      await syncConfig("acme");
      expect(await verifyTenantConfig(deps, "acme")).toMatchObject({
        method: "sync-dry-run",
        ok: true,
        differences: [],
      });
      expect((await getConfigSyncStatus(deps, "acme"))?.drifted).toBe(false);

      recipientKeys.acme = { id: "a2", key: b64Key(12) };
      expect((await getConfigSyncStatus(deps, "acme"))?.drifted).toBe(true);
      recipientKeys.acme = undefined;
      expect((await getConfigSyncStatus(deps, "acme"))?.drifted).toBe(true);
    });

    it("sends a secret that was changed, and only that one as changed", async () => {
      const first = await syncConfig("acme");
      const [action] = (await cp.actions.list(CP)).actions;
      await encryptedCp.actions.update(CP, action!.id, {
        secrets: [{ name: "KEY", value: "a new value" }],
      });

      const preview = await syncConfig("acme", DRY_RUN);
      expect(preview.changes).toEqual(["action:enrich"]);
      const second = await syncConfig("acme");
      expect(second.changes).toEqual(["action:enrich"]);
      expect(second.hash).not.toBe(first.hash);
    });

    it("syncs again under the new key after a rotation", async () => {
      const first = await syncConfig("acme");
      acme.state.keys = { ...acme.state.keys, a2: b64Key(12) };
      recipientKeys.acme = { id: "a2", key: b64Key(12) };

      const second = await syncConfig("acme");
      expect(second.status).toBe("applied");
      expect(second.hash).not.toBe(first.hash);
      await expectReadable(acme, "acme", "a2", 4);
      expect((await syncConfig("acme")).status).toBe("up-to-date");

      // The synced rows no longer need the old key.
      acme.state.keys = { a2: b64Key(12) };
      expect((await syncConfig("acme", DRY_RUN)).changes).toEqual([]);
    });

    it("rewrites rows an earlier sync copied under a shared key", async () => {
      acme.state.controlPlaneKey = b64Key(8);
      await createDispatchSyncConfig({ ...common, controlPlaneAdapters: cp })(
        "acme",
        APPLY,
      );
      expect((await storedSecrets(acme, "acme")).map(parseKeyId)).toEqual(
        Array(4).fill("cp"),
      );

      expect((await syncConfig("acme")).status).toBe("applied");
      acme.state.controlPlaneKey = undefined;
      await expectReadable(acme, "acme", "a1", 4);
    });

    it("encrypts a secret the control plane still stores in the clear", async () => {
      await cp.connections.update(CP, "google", {
        options: { client_id: "client", client_secret: SECRETS.google },
      });
      await syncConfig("acme");
      await expectOnlyReadableBy(acme.pushes[0]!.body, acme, globex, 4);
      await expectReadable(acme, "acme", "a1", 4);
    });
  });

  describe("sync-defaults", () => {
    it.each(["decrypting", "stored"])(
      "sends no readable secret, from the %s adapters",
      async (layer) => {
        const adapters = layer === "stored" ? cp : encryptedCp;
        for (const [id, worker, other, keyId] of [
          ["acme", acme, globex, "a1"],
          ["globex", globex, acme, "g1"],
        ] as const) {
          const result = await syncDefaults(id, adapters);
          expect(result.connections).toMatchObject({ upserted: 1, errors: [] });
          expect(result.hookCode).toMatchObject({ upserted: 1, errors: [] });
          expect(result.emailProvider.errors).toEqual([]);
          await expectOnlyReadableBy(worker.pushes[0]!.body, worker, other, 3);
          await expectReadable(worker, CP, keyId, 3);
        }
      },
    );

    it("is refused before any write by a worker that lacks the key", async () => {
      acme.state.keys = {};
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      await expect(syncDefaults("acme")).rejects.toThrow(
        /422 \(sync_defaults_key_ring\).*key id\(s\).*a1/,
      );
      spy.mockRestore();
      expect(await acme.raw.tenants.get(CP)).toBeNull();
    });
  });

  describe("a resource server's signing secret", () => {
    const signingSecrets = async (worker: TenantWorker, tenantId: string) =>
      (await worker.raw.resourceServers.list(tenantId)).resource_servers.map(
        (rs) => rs.signing_secret,
      );

    it("is not sent, and one the worker already has is kept", async () => {
      // What earlier pushes without the option left behind.
      acme.state.controlPlaneKey = b64Key(8);
      await createDispatchSyncConfig({ ...common, controlPlaneAdapters: cp })(
        "acme",
        APPLY,
      );
      await createDispatchSyncDefaults({
        ...common,
        controlPlaneAdapters: encryptedCp,
      })("acme");
      expect(await signingSecrets(acme, "acme")).toEqual([SECRETS.signing]);
      expect(await signingSecrets(acme, CP)).toEqual([SECRETS.signing]);

      const preview = await syncConfig("acme", DRY_RUN);
      expect(preview.changes.join()).not.toContain("resourceServer");
      await syncConfig("acme");
      await syncDefaults("acme");
      expect(acme.pushes.at(-1)?.body).toContain("https://api.example.com");
      for (const { path, body } of acme.pushes) {
        expect(body.includes("signing_secret")).toBe(
          !path.endsWith("/encrypted"),
        );
      }
      expect(await signingSecrets(acme, "acme")).toEqual([SECRETS.signing]);
      expect(await signingSecrets(acme, CP)).toEqual([SECRETS.signing]);

      const deps = {
        adapters: cp,
        controlPlaneTenantId: CP,
        recipientKeyId: async (id: string) => recipientKeys[id]?.id,
        syncConfig,
      };
      expect((await syncConfig("acme")).status).toBe("up-to-date");
      expect(await verifyTenantConfig(deps, "acme")).toMatchObject({
        ok: true,
        differences: [],
      });
      expect((await getConfigSyncStatus(deps, "acme"))?.drifted).toBe(false);
    });

    it("shows no difference when the worker has an empty one", async () => {
      await syncConfig("acme");
      const [copy] = (await acme.raw.resourceServers.list("acme"))
        .resource_servers;
      await acme.raw.resourceServers.update("acme", copy!.id!, {
        signing_secret: "",
      });
      expect(await signingSecrets(acme, "acme")).toEqual([""]);
      expect((await syncConfig("acme", DRY_RUN)).changes).toEqual([]);
    });

    it("survives an update of the rest of the row", async () => {
      acme.state.controlPlaneKey = b64Key(8);
      await createDispatchSyncConfig({ ...common, controlPlaneAdapters: cp })(
        "acme",
        APPLY,
      );
      await syncConfig("acme");
      const [api] = (await cp.resourceServers.list(CP)).resource_servers;
      await cp.resourceServers.update(CP, api!.id!, { name: "Renamed" });

      expect((await syncConfig("acme")).changes).toEqual([
        "resourceServer:https://api.example.com",
      ]);
      expect(await signingSecrets(acme, "acme")).toEqual([SECRETS.signing]);
    });

    it("is not created, and changing it changes no row", async () => {
      await syncConfig("acme");
      expect(await signingSecrets(acme, "acme")).toEqual([undefined]);
      const [api] = (await cp.resourceServers.list(CP)).resource_servers;
      await cp.resourceServers.update(CP, api!.id!, { signing_secret: "new" });
      expect((await syncConfig("acme")).changes).toEqual([]);
      expect(await signingSecrets(acme, "acme")).toEqual([undefined]);
      expect((await syncConfig("acme")).status).toBe("up-to-date");
    });
  });

  describe("the worker checks what it is sent", () => {
    beforeEach(() => {
      acme.state.controlPlaneKey = b64Key(8);
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      return () => spy.mockRestore();
    });

    /** Sends the last push again with each text in `from` replaced by `to`. */
    async function resend(from: string[], to: string) {
      const { path, body } = acme.pushes.at(-1)!;
      return acme.fetch(`https://tenant.internal${path}`, {
        method: "POST",
        headers: { authorization: "Bearer push-secret" },
        body: from.reduce((text, value) => text.replaceAll(value, to), body),
      });
    }

    const routes = [
      ["sync-config", () => syncConfig("acme", DRY_RUN)],
      ["sync-defaults", () => syncDefaults("acme")],
    ] as const;

    it.each(routes)("%s: refuses a readable secret", async (_name, send) => {
      await send();
      for (const value of ciphertextsIn(JSON.parse(acme.pushes.at(-1)!.body))) {
        const response = await resend([value], "readable");
        expect(response.status).toBe(422);
        const text = await response.text();
        expect(text).toMatch(/a secret of .* is not encrypted/);
        expect(text).not.toContain("readable");
        acme.pushes.pop();
      }
    });

    it.each(routes)(
      "%s: refuses a secret under a key that is not its own",
      async (_name, send) => {
        await send();
        const [first] = ciphertextsIn(JSON.parse(acme.pushes.at(-1)!.body));
        const stored = await cp.connections.get(CP, "google");
        const underCp = stored?.options?.client_secret;
        const untagged = (
          await createEncryptedDataAdapterWithKeyRing(cp, await acme.ring())
            .connections.create("acme", {
              name: "own",
              strategy: "google-oauth2",
              options: { client_secret: "x" },
            })
            .then(() => cp.connections.list("acme"))
        ).connections[0]?.options?.client_secret;

        for (const [value, keyId] of [
          [underCp, "cp"],
          [untagged, "default"],
        ]) {
          const response = await resend([first!], value!);
          expect(response.status).toBe(422);
          expect(await response.text()).toContain(
            `key id(s) \\"${keyId}\\" are not this tenant's own`,
          );
          acme.pushes.pop();
        }
      },
    );

    it.each(routes)("%s: refuses a signing secret", async (_name, send) => {
      await send();
      const response = await resend(
        ['"signing_alg":"HS256"'],
        '"signing_alg":"HS256","signing_secret":"readable"',
      );
      expect(response.status).toBe(422);
      expect(await response.text()).toMatch(/a secret of resource server/);
    });

    it("does not answer up-to-date after it lost its key", async () => {
      await syncConfig("acme");
      expect((await syncConfig("acme")).status).toBe("up-to-date");
      acme.state.keys = {};
      await expect(syncConfig("acme")).rejects.toThrow(
        /422 \(sync_config_key_ring\).*a1/,
      );
    });
  });

  describe("fails closed", () => {
    const senders = [
      ["sync-config", (id: string) => syncConfig(id)],
      ["sync-config dry run", (id: string) => syncConfig(id, DRY_RUN)],
      ["sync-defaults", (id: string) => syncDefaults(id, cp)],
    ] as const;

    async function expectNothingSent(
      send: (id: string) => Promise<unknown>,
      reason: RegExp,
    ) {
      const error = await send("acme").then(
        () => undefined,
        (e: unknown) => e,
      );
      if (!(error instanceof Error)) throw new Error("expected an error");
      expect(error.message).toMatch(reason);
      expect(error.cause).toBeUndefined();
      for (const secret of [...Object.values(SECRETS), "enc:v1", b64Key(8)]) {
        expect(error.message).not.toContain(secret);
      }
      expect(acme.pushes).toEqual([]);
      expect((await cp.tenants.get("acme"))?.config_sync_hash).toBeFalsy();
    }

    it.each(senders)("%s: the tenant has no key", async (_name, send) => {
      recipientKeys.acme = undefined;
      await expectNothingSent(send, /"acme": it has no key/);
    });

    it.each(senders)("%s: the key lookup throws", async (_name, send) => {
      recipientEncryption.getRecipientKey = async () => {
        throw new Error(`bad key ${b64Key(8)}`);
      };
      await expectNothingSent(send, /looking up its key failed/);
    });

    it.each(senders)("%s: a secret cannot be opened", async (_name, send) => {
      recipientEncryption.sourceKeyRing = {
        default: await loadEncryptionKey(b64Key(7)),
      };
      await expectNothingSent(send, /a secret of .* cannot be decrypted/);
    });

    it.each(senders)(
      "%s: the key is one of the control plane's",
      async (_name, send) => {
        recipientKeys.acme = { id: "a1", key: b64Key(8) };
        await expectNothingSent(send, /one of the control plane's own keys/);
      },
    );

    it.each(senders)("%s: the key id is malformed", async (_name, send) => {
      recipientKeys.acme = { id: `${b64Key(8)}:`, key: b64Key(11) };
      await expectNothingSent(send, /key or key id is not valid/);
    });

    it.each(senders)(
      "%s: ciphertext is in a field that holds no secret",
      async (_name, send) => {
        const stored = await cp.connections.get(CP, "google");
        await cp.connections.update(CP, "google", {
          display_name: stored?.options?.client_secret,
        });
        await expectNothingSent(send, /in a field that is not a secret/);
      },
    );
  });

  describe("mixed versions", () => {
    it("an older worker is not written to and the error says what to do", async () => {
      acme.state.old = true;
      for (const send of [syncConfig, (id: string) => syncDefaults(id)]) {
        await expect(send("acme")).rejects.toThrow(/404.*upgrade it first/);
      }
      expect(await storedSecrets(acme, "acme")).toEqual([]);
      expect(await acme.raw.tenants.get(CP)).toBeNull();
    });

    it("a worker answers 404 on an internal path it does not know", async () => {
      const response = await acme.fetch(
        "https://tenant.internal/internal/unknown/encrypted",
        {
          method: "POST",
          headers: { authorization: "Bearer push-secret" },
          body: "{}",
        },
      );
      expect(response.status).toBe(404);
    });

    it("an older control plane still reaches a worker that has the shared key", async () => {
      acme.state.controlPlaneKey = b64Key(8);
      const sync = createDispatchSyncConfig({
        ...common,
        controlPlaneAdapters: cp,
      });
      expect((await sync("acme", APPLY)).status).toBe("applied");
      expect(acme.pushes[0]!.path).toBe("/internal/sync-config");

      // Without the shared key nothing is written.
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      await expect(sync("globex", APPLY)).rejects.toThrow(
        /422 \(sync_config_key_ring\)/,
      );
      spy.mockRestore();
      expect(await storedSecrets(globex, "globex")).toEqual([]);
    });

    it("an encrypted route needs the shared secret too", async () => {
      for (const route of ["sync-config", "sync-defaults"]) {
        const response = await acme.fetch(
          `https://tenant.internal/internal/${route}/encrypted`,
          { method: "POST", body: "{}" },
        );
        expect(response.status).toBe(401);
      }
    });
  });

  describe("the worker's own keys", () => {
    const writeDefaults = () =>
      createDispatchSyncDefaults({
        ...common,
        controlPlaneAdapters: encryptedCp,
      })("acme");

    it("only reads with a new key until it is told to write with it", async () => {
      acme.state.controlPlaneKey = b64Key(8);
      await writeDefaults();
      const stored = await acme.raw.emailProviders.get(CP);
      expect(ciphertextsIn(stored).map(parseKeyId)).toEqual(["cp"]);

      // The shared key stays until the rows are rewritten: a sync reads the
      // stored row before it replaces it.
      acme.state.writeKeyId = "a1";
      const result = await writeDefaults();
      expect(result.connections.errors).toEqual([]);
      acme.state.controlPlaneKey = undefined;
      await expectReadable(acme, CP, "a1", 3);
    });

    it("refuses a reserved id and a write key it does not have", async () => {
      acme.state.writeKeyId = "missing";
      await expect(syncConfig("acme")).rejects.toThrow(/writeKeyId/);
      acme.state.writeKeyId = undefined;
      acme.state.keys = { cp: b64Key(11) };
      await expect(syncConfig("acme")).rejects.toThrow(/reserved/);
    });
  });
});
