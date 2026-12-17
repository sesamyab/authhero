import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TenantOperation } from "@authhero/adapter-interfaces";
import {
  DIRECTORY_SYNC_OPERATION_KIND,
  DirectorySyncStepRunner,
  runDirectorySync,
  runDirectorySyncOperation,
} from "../../src";
import { GOOGLE_DEFAULT_MAPPING } from "../../src/helpers/directory-sync/mapping";
import { newSyncState } from "../../src/helpers/directory-sync/state";
import { TenantOperationExecutorBinding } from "../../src/types";
import { GoogleUser, MockGoogle } from "./mock-google";
import { TestServer, getTestServer } from "./test-server";
import { getAdminToken } from "./token";

const TENANT = "tenantId";
const CONNECTION = "con_google";
const PATH = `/connections/${CONNECTION}/directory-provisioning`;
const USERS = 7;

const person = (i: number): GoogleUser => ({
  id: `${i}`,
  primaryEmail: `user${i}@acme.example`,
  name: { fullName: `User ${i}`, givenName: `User${i}`, familyName: "Test" },
  suspended: false,
});

/** Runs every step at once, as a durable engine would one after the other. */
class InlineSteps implements DirectorySyncStepRunner {
  names: string[] = [];
  sleeps = 0;
  onSleep?: () => void;
  constructor(withSleep = true) {
    if (!withSleep) this.sleep = undefined;
  }
  async do<T>(name: string, fn: () => Promise<T>): Promise<T> {
    this.names.push(name);
    return fn();
  }
  sleep?: (name: string, duration: number) => Promise<void> = async (name) => {
    this.names.push(name);
    this.sleeps++;
    this.onSleep?.();
  };
}

describe("directory-sync operation", () => {
  let google: MockGoogle;
  beforeEach(() => {
    google = new MockGoogle().install();
    google.users = Array.from({ length: USERS }, (_, i) => person(i));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function setup(
    tenantOperationExecutor?: (
      server: () => TestServer,
    ) => TenantOperationExecutorBinding,
  ) {
    let current: TestServer | undefined;
    const server = await getTestServer({
      tenantOperationExecutor: tenantOperationExecutor?.(() => {
        if (!current) throw new Error("no server");
        return current;
      }),
    });
    current = server;
    const { data } = server.env;
    await data.connections.create(TENANT, {
      id: CONNECTION,
      name: "acme",
      strategy: "google-apps",
      options: {
        client_id: "google-client",
        client_secret: "google-secret",
        domain: "acme.example",
        api_enable_users: true,
        admin_refresh_token: "refresh",
        set_user_root_attributes: "never_on_login",
      },
    });
    await provisionings(server).create(TENANT, {
      connection_id: CONNECTION,
      strategy: "google-apps",
      mapping: [...GOOGLE_DEFAULT_MAPPING],
      synchronize_automatically: true,
      synchronize_groups: "off",
    });
    return server;
  }

  function provisionings(server: TestServer) {
    const adapter = server.env.data.directoryProvisionings;
    if (!adapter) throw new Error("no directoryProvisionings");
    return adapter;
  }
  function operations(server: TestServer) {
    const adapter = server.env.data.tenantOperations;
    if (!adapter) throw new Error("no tenantOperations");
    return adapter;
  }

  /** What "Synchronize now" stores before it starts the sync. */
  async function request(server: TestServer, synchronization_id = "dsync_1") {
    const now = new Date().toISOString();
    const accepted = await provisionings(server).requestSync(
      TENANT,
      CONNECTION,
      {
        synchronization_id,
        state: newSyncState({ scheduled: false, created_at: now }),
        now,
        stale_before: now,
      },
    );
    expect(accepted).toBe(true);
    return operations(server).create({
      tenant_id: TENANT,
      kind: DIRECTORY_SYNC_OPERATION_KIND,
      engine: "test",
      input: { connection_id: CONNECTION, synchronization_id },
    });
  }

  const run = (
    server: TestServer,
    operation: TenantOperation,
    step: DirectorySyncStepRunner,
    options: { maxWrites?: number; maxSlices?: number } = {},
  ) =>
    runDirectorySyncOperation({
      config: { dataAdapter: server.env.data },
      env: server.env,
      operation_id: operation.id,
      step,
      maxWrites: 2,
      ...options,
    });

  const userCount = async (server: TestServer) =>
    (
      await server.env.data.users.list(TENANT, {
        page: 0,
        per_page: 100,
        include_totals: false,
        q: "provider:google-apps",
      })
    ).users.length;

  it("runs a sync that needs several slices to the end", async () => {
    const server = await setup();
    const operation = await request(server);
    const steps = new InlineSteps();

    const finished = await run(server, operation, steps);

    expect(await userCount(server)).toBe(USERS);
    // Two users per slice; the last one also finishes the sync.
    expect(steps.names.filter((it) => it.startsWith("slice")).length).toBe(
      Math.ceil(USERS / 2),
    );
    expect(steps.sleeps).toBe(0);
    expect(finished).toMatchObject({
      status: "succeeded",
      finished_at: expect.any(String),
      result: {
        connection_id: CONNECTION,
        synchronization_id: "dsync_1",
        synchronization_status: "completed",
      },
    });
    const provisioning = await provisionings(server).get(TENANT, CONNECTION);
    expect(provisioning).toMatchObject({
      last_synchronization_status: "completed",
    });
    expect(provisioning?.synchronization_id).toBeUndefined();
  });

  it("waits for a run that holds the sync, without taking it over", async () => {
    const server = await setup();
    const operation = await request(server);
    vi.useFakeTimers({ toFake: ["Date"] });
    // The scheduled job is working on it.
    const claimed = await provisionings(server).claim(TENANT, CONNECTION, {
      token: "cron",
      now: new Date().toISOString(),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(claimed).toBeTruthy();
    const steps = new InlineSteps();
    // The scheduled job stops; its lease expires while the operation waits.
    steps.onSleep = () => vi.setSystemTime(Date.now() + 2 * 60_000);

    const finished = await run(server, operation, steps);

    expect(steps.sleeps).toBe(1);
    expect(finished?.status).toBe("succeeded");
    expect(await userCount(server)).toBe(USERS);
  });

  it("leaves a sync that another run holds to it without a way to wait", async () => {
    const server = await setup();
    const operation = await request(server);
    await provisionings(server).claim(TENANT, CONNECTION, {
      token: "cron",
      now: new Date().toISOString(),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });

    const finished = await run(server, operation, new InlineSteps(false));

    expect(await userCount(server)).toBe(0);
    expect(finished).toMatchObject({
      status: "failed",
      error: expect.stringContaining("left to the scheduled job"),
    });
  });

  it("ends when the scheduled job has finished the sync", async () => {
    const server = await setup();
    const operation = await request(server);
    await runDirectorySync({
      config: { dataAdapter: server.env.data },
      env: server.env,
    });
    const steps = new InlineSteps();

    const finished = await run(server, operation, steps);

    expect(steps.names).toEqual(["start", "slice 1", "finish"]);
    expect(finished).toMatchObject({
      status: "succeeded",
      result: { synchronization_status: "completed" },
    });
  });

  it("keeps the operation row in its own store, apart from the tenant's data", async () => {
    // The tenant's database has the provisioning and gets the users; the
    // control plane's has the operation.
    const tenant = await setup();
    const controlPlane = await getTestServer();
    const now = new Date().toISOString();
    await provisionings(tenant).requestSync(TENANT, CONNECTION, {
      synchronization_id: "dsync_1",
      state: newSyncState({ scheduled: false, created_at: now }),
      now,
      stale_before: now,
    });
    const operation = await operations(controlPlane).create({
      tenant_id: TENANT,
      kind: DIRECTORY_SYNC_OPERATION_KIND,
      engine: "test",
      input: { connection_id: CONNECTION, synchronization_id: "dsync_1" },
    });

    const finished = await runDirectorySyncOperation({
      config: { dataAdapter: tenant.env.data },
      env: tenant.env,
      operation_id: operation.id,
      stores: { tenantOperations: operations(controlPlane) },
      step: new InlineSteps(),
    });

    expect(await userCount(tenant)).toBe(USERS);
    expect(finished?.status).toBe("succeeded");
    expect(await operations(controlPlane).get(operation.id)).toMatchObject({
      status: "succeeded",
      result: { synchronization_status: "completed" },
    });
    expect(await operations(tenant).get(operation.id)).toBeNull();
  });

  it("throws when the operation row isn't in the store, so that it is reconciled as failed", async () => {
    const server = await setup();
    await request(server);
    const steps = new InlineSteps();
    await expect(
      runDirectorySyncOperation({
        config: { dataAdapter: server.env.data },
        env: server.env,
        operation_id: "op_elsewhere",
        step: steps,
      }),
    ).rejects.toThrow("op_elsewhere not found");
    expect(steps.names).toEqual(["start"]);
    expect(await userCount(server)).toBe(0);
  });

  it("fails an operation without its input", async () => {
    const server = await setup();
    const operation = await operations(server).create({
      tenant_id: TENANT,
      kind: DIRECTORY_SYNC_OPERATION_KIND,
      engine: "test",
    });
    const finished = await run(server, operation, new InlineSteps());
    expect(finished).toMatchObject({
      status: "failed",
      error: expect.stringContaining("connection_id"),
    });
  });

  describe("Synchronize now", () => {
    async function call(server: TestServer, method: string, path: string) {
      const response = await server.managementApp.request(
        path,
        {
          method,
          headers: {
            authorization: `Bearer ${await getAdminToken()}`,
            "tenant-id": TENANT,
            "content-type": "application/json",
          },
        },
        server.env,
      );
      return { status: response.status, body: await response.json() };
    }

    /** An executor that runs the operation at once, two writes a slice. */
    const executor =
      (calls: string[], fail = false) =>
      (server: () => TestServer): TenantOperationExecutorBinding => ({
        engine: "test",
        kinds: [DIRECTORY_SYNC_OPERATION_KIND],
        async enqueue(params) {
          calls.push(params.kind);
          if (fail) throw new Error("the engine is down");
          const operation = await operations(server()).create({
            ...params,
            engine: "test",
          });
          return (
            (await run(server(), operation, new InlineSteps())) ?? operation
          );
        },
      });

    it("hands the whole sync to an executor that runs directory-sync", async () => {
      const calls: string[] = [];
      const server = await setup(executor(calls));
      const response = await call(server, "POST", `${PATH}/synchronizations`);
      expect(response).toMatchObject({
        status: 201,
        body: { status: "pending", connection_id: CONNECTION },
      });
      expect(calls).toEqual([DIRECTORY_SYNC_OPERATION_KIND]);
      expect(await userCount(server)).toBe(USERS);

      const { operations: listed } = await operations(server).list({
        tenant_id: TENANT,
        kind: DIRECTORY_SYNC_OPERATION_KIND,
      });
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({
        status: "succeeded",
        initiated_by: expect.any(String),
        input: {
          connection_id: CONNECTION,
          synchronization_id: response.body.synchronization_id,
        },
      });
    });

    it("runs one slice itself when the executor can't take it", async () => {
      const calls: string[] = [];
      const server = await setup(executor(calls, true));
      expect(
        (await call(server, "POST", `${PATH}/synchronizations`)).status,
      ).toBe(201);
      expect(calls).toEqual([DIRECTORY_SYNC_OPERATION_KIND]);
      // The request's own slice: 40 writes, enough for this directory.
      expect(await userCount(server)).toBe(USERS);
    });

    it("doesn't use an executor that doesn't list directory-sync", async () => {
      const enqueue = vi.fn();
      const server = await setup(() => ({ engine: "inline", enqueue }));
      expect(
        (await call(server, "POST", `${PATH}/synchronizations`)).status,
      ).toBe(201);
      expect(enqueue).not.toHaveBeenCalled();
      expect(await userCount(server)).toBe(USERS);
    });
  });
});
