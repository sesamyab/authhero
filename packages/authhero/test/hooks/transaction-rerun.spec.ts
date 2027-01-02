import { afterEach, describe, expect, it, vi } from "vitest";
import { type DataAdapters, Strategy } from "@authhero/adapter-interfaces";
import { getAdminToken } from "../helpers/token";
import { getTestServer } from "../helpers/test-server";

/**
 * A database can roll back a user write because of a deadlock, and the adapter
 * then runs the transaction's callback again. Hooks, webhooks, events and logs
 * are outside of the transaction, and must still happen once.
 */

const TENANT_ID = "tenantId";
const EMAIL = "member@example.com";
const PRIMARY_ID = "email|primary";
const OTHER_ID = "auth0|other";

/** Rolls back the first run of every transaction that may run again. */
function rollBackFirstRuns(data: DataAdapters) {
  const transaction = data.transaction;
  const runs = { count: 0 };
  data.transaction = async (fn, options) => {
    if (options?.retryLockConflicts) {
      const deadlock = new Error("deadlock");
      await transaction(async (trx) => {
        await fn(trx);
        throw deadlock;
      }).catch((error: unknown) => {
        if (error !== deadlock) throw error;
      });
      runs.count++;
    }
    return transaction(fn, options);
  };
  return runs;
}

async function setup() {
  const webhooks: string[] = [];
  const { env, managementApp } = await getTestServer({ outbox: true });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    webhooks.push(JSON.parse(String(init?.body)).trigger_id);
    return new Response("{}");
  });
  const createUser = (user_id: string, email_verified: boolean) =>
    env.data.users.create(TENANT_ID, {
      user_id,
      email: EMAIL,
      email_verified,
      provider: user_id.split("|")[0] ?? "",
      connection: user_id.startsWith("auth0|")
        ? Strategy.USERNAME_PASSWORD
        : "email",
      is_social: false,
    });
  await createUser(PRIMARY_ID, true);

  for (const trigger_id of [
    "post-user-registration",
    "post-user-update",
    "post-user-deletion",
  ] as const) {
    await env.data.hooks.create(TENANT_ID, {
      url: "https://hooks.example.com",
      trigger_id,
      enabled: true,
      synchronous: false,
    });
  }

  const authorization = `Bearer ${await getAdminToken()}`;
  const request = (method: string, path: string, body?: unknown) =>
    managementApp.request(
      path,
      {
        method,
        headers: {
          authorization,
          "tenant-id": TENANT_ID,
          "content-type": "application/json",
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      },
      env,
    );
  const logged = async (type: string) =>
    (await env.data.logs.list(TENANT_ID, { per_page: 100 })).logs.filter(
      (log) => log.type === type,
    );
  const linkedTo = async (user_id: string) =>
    (await env.data.users.get(TENANT_ID, user_id))?.linked_to;
  const path = (user_id: string) => `/users/${encodeURIComponent(user_id)}`;
  return { env, createUser, request, logged, linkedTo, path, webhooks };
}

describe("a transaction that runs twice", () => {
  afterEach(() => vi.restoreAllMocks());

  it("updates and links a user once", async () => {
    const { env, createUser, request, linkedTo, path, webhooks } =
      await setup();
    await createUser(OTHER_ID, false);
    let hookCalls = 0;
    env.hooks = {
      onExecutePreUserUpdate: async () => {
        hookCalls++;
      },
    };
    const runs = rollBackFirstRuns(env.data);

    const response = await request("PATCH", path(OTHER_ID), {
      email_verified: true,
      connection: Strategy.USERNAME_PASSWORD,
    });
    expect(response.status).toBe(200);
    expect(runs.count).toBe(1);
    expect(hookCalls).toBe(1);
    expect(webhooks).toEqual(["post-user-update"]);
    expect(await linkedTo(OTHER_ID)).toBe(PRIMARY_ID);
  });

  it("registers a linked user once", async () => {
    const { env, request, linkedTo, webhooks } = await setup();
    const runs = rollBackFirstRuns(env.data);

    const response = await request("POST", "/users", {
      user_id: "other",
      email: EMAIL,
      email_verified: true,
      connection: Strategy.USERNAME_PASSWORD,
      password: "Passw0rd!Passw0rd!",
    });
    expect(response.status).toBe(201);
    expect(runs.count).toBe(1);
    expect(webhooks).toEqual(["post-user-registration"]);
    expect(await linkedTo(OTHER_ID)).toBe(PRIMARY_ID);
  });

  it("looks for the primary again when it registers a user", async () => {
    const { env, request, linkedTo } = await setup();
    const transaction = env.data.transaction;
    let first = true;
    env.data.transaction = async (fn, options) => {
      if (first && options?.retryLockConflicts) {
        first = false;
        const deadlock = new Error("deadlock");
        await transaction(async (trx) => {
          await fn(trx);
          throw deadlock;
        }).catch((error: unknown) => {
          if (error !== deadlock) throw error;
        });
        // The transaction that won deleted the primary.
        await transaction((trx) => trx.users.remove(TENANT_ID, PRIMARY_ID));
      }
      return transaction(fn, options);
    };

    const response = await request("POST", "/users", {
      user_id: "other",
      email: EMAIL,
      email_verified: true,
      connection: Strategy.USERNAME_PASSWORD,
      password: "Passw0rd!Passw0rd!",
    });
    expect(response.status).toBe(201);
    expect(first).toBe(false);
    expect(await env.data.users.get(TENANT_ID, OTHER_ID)).not.toBeNull();
    expect(await linkedTo(OTHER_ID)).toBeFalsy();
  });

  it("deletes a user once", async () => {
    const { env, createUser, request, logged, path, webhooks } = await setup();
    await createUser(OTHER_ID, false);
    await env.data.users.update(TENANT_ID, OTHER_ID, {
      linked_to: PRIMARY_ID,
    });
    const hookCalls: string[] = [];
    env.hooks = {
      onExecutePreUserDeletion: async () => void hookCalls.push("pre"),
      onExecutePostUserDeletion: async () => void hookCalls.push("post"),
    };
    const runs = rollBackFirstRuns(env.data);

    expect((await request("DELETE", path(PRIMARY_ID))).status).toBe(204);
    expect(runs.count).toBe(1);
    expect(hookCalls).toEqual(["pre", "post"]);
    expect(webhooks).toEqual(["post-user-deletion"]);
    const deletions = await logged("sdu");
    expect(deletions).toHaveLength(1);
    expect(deletions[0]?.details?.linked_user_ids).toEqual([OTHER_ID]);
  });
});
