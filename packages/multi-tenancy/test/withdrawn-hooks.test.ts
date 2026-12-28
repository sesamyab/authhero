import { beforeEach, describe, expect, it, vi } from "vitest";
import { Kysely, SqliteDialect } from "kysely";
import SQLite from "better-sqlite3";
import createAdapters, {
  Database,
  migrateToLatest,
} from "@authhero/kysely-adapter";
import { DataAdapters } from "@authhero/adapter-interfaces";
import { createDefaultDestinations, LocalCodeExecutor } from "authhero";
import {
  applyControlPlaneDefaultsPayload,
  buildControlPlaneDefaultsPayload,
  createDirectRolloutAdapter,
} from "../src/rollout";
import type { ControlPlaneDefaultsPayload } from "../src/rollout";
import { withRuntimeFallback } from "../src/middleware/settings-inheritance";

const CP = "cp";
const T1 = "t1";
const TRIGGER = "post-user-registration";
const CODE = "exports.onExecutePostUserRegistration = async () => {};";

async function makeAdapters(tenantIds: string[]): Promise<DataAdapters> {
  const db = new Kysely<Database>({
    dialect: new SqliteDialect({ database: new SQLite(":memory:") }),
  });
  await migrateToLatest(db, false);
  const adapters: DataAdapters = createAdapters(db);
  for (const id of tenantIds) {
    await adapters.tenants.create({
      id,
      friendly_name: id,
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "Sender",
    });
  }
  return adapters;
}

describe("control plane hooks that are no longer shared", () => {
  let cp: DataAdapters;
  let tenant: DataAdapters;

  beforeEach(async () => {
    cp = await makeAdapters([CP, T1]);
    tenant = await makeAdapters([CP, T1]);
  });

  async function share(name: string) {
    const action = await cp.actions.create(CP, {
      name,
      code: CODE,
      secrets: [{ name: "KEY", value: `secret-${name}` }],
    });
    const hook = await cp.hooks.create(CP, {
      trigger_id: TRIGGER,
      enabled: true,
      synchronous: true,
      code_id: action.id,
      scope: "shared",
    });
    return { action, hook };
  }

  const build = (
    entities?: Parameters<typeof buildControlPlaneDefaultsPayload>[2],
  ): Promise<ControlPlaneDefaultsPayload> =>
    buildControlPlaneDefaultsPayload(cp, CP, entities, T1);
  const apply = (
    payload: ControlPlaneDefaultsPayload,
    target = tenant,
    continueOnError = true,
  ) =>
    applyControlPlaneDefaultsPayload(
      // As it arrives over the wire.
      JSON.parse(JSON.stringify(payload)),
      target,
      CP,
      { continueOnError },
    );
  const sync = async () => apply(await build());

  /**
   * The secrets the tenant's worker gives to the hooks it runs. A hook whose
   * code is missing runs nothing, which the delivery reports as a failure.
   */
  async function secretsRun(): Promise<unknown[]> {
    const seen: unknown[] = [];
    const local = new LocalCodeExecutor();
    const destination = createDefaultDestinations({
      dataAdapter: withRuntimeFallback(tenant, { controlPlaneTenantId: CP }),
      codeExecutor: {
        execute: (params) => {
          seen.push(params.event.secrets);
          return local.execute(params);
        },
      },
    }).find((d) => d.name === "code-hooks");
    await destination
      ?.deliver([
        {
          eventId: `event-${Math.random()}`,
          tenantId: T1,
          triggerId: TRIGGER,
          user: { user_id: "email|user" },
        },
      ])
      .catch((error: Error) => {
        if (!/code_id \S+ not found/.test(error.message)) throw error;
      });
    return seen;
  }

  const hookIds = async () =>
    (await tenant.hooks.list(CP)).hooks.map((h) => h.hook_id).sort();

  it("stops a deleted hook and removes its action with the secret", async () => {
    const gone = await share("gone");
    const kept = await share("kept");
    await sync();
    expect(await secretsRun()).toHaveLength(2);

    await cp.hooks.remove(CP, gone.hook.hook_id);
    await cp.actions.remove(CP, gone.action.id);
    const result = await sync();

    expect(result.withdrawnHooks).toEqual({ hooks: 1, code: 1 });
    expect(await secretsRun()).toEqual([{ KEY: "secret-kept" }]);
    expect(await hookIds()).toEqual([kept.hook.hook_id]);
    expect(await tenant.actions.get(CP, gone.action.id)).toBeNull();
  });

  it("does the same for a hook set to local, the last one included", async () => {
    const { hook, action } = await share("a");
    await sync();
    await cp.hooks.update(CP, hook.hook_id, { scope: "local" });

    await sync();

    expect(await secretsRun()).toEqual([]);
    expect(await hookIds()).toEqual([]);
    expect(await tenant.actions.get(CP, action.id)).toBeNull();

    // And it comes back when it is shared again.
    await cp.hooks.update(CP, hook.hook_id, { scope: "shared" });
    await sync();
    expect(await secretsRun()).toEqual([{ KEY: "secret-a" }]);
  });

  it("removes the code of an action that was deleted under its hook", async () => {
    const { hook, action } = await share("a");
    await sync();
    await cp.actions.remove(CP, action.id);

    const result = await sync();

    expect(result.withdrawnHooks).toEqual({ hooks: 0, code: 1 });
    expect(await hookIds()).toEqual([hook.hook_id]);
    expect(await secretsRun()).toEqual([]);
  });

  it("removes hook code, also when the hook moved to other code", async () => {
    const old = await cp.hookCode.create(CP, {
      code: CODE,
      secrets: { KEY: "old" },
    });
    const next = await cp.hookCode.create(CP, {
      code: CODE,
      secrets: { KEY: "next" },
    });
    const hook = await cp.hooks.create(CP, {
      trigger_id: TRIGGER,
      enabled: true,
      code_id: old.id,
      scope: "shared",
    });
    await sync();
    await cp.hooks.update(CP, hook.hook_id, { code_id: next.id });

    await sync();

    expect(await tenant.hookCode.get(CP, old.id)).toBeNull();
    expect(await secretsRun()).toEqual([{ KEY: "next" }]);
  });

  it("keeps code that another shared hook still runs", async () => {
    const { hook, action } = await share("a");
    const second = await cp.hooks.create(CP, {
      trigger_id: TRIGGER,
      enabled: true,
      code_id: action.id,
      scope: "platform",
    });
    await sync();
    await cp.hooks.remove(CP, hook.hook_id);

    expect((await sync()).withdrawnHooks).toEqual({ hooks: 1, code: 0 });
    expect(await hookIds()).toEqual([second.hook_id]);
    expect(await secretsRun()).toEqual([{ KEY: "secret-a" }]);
  });

  it("does the same through the direct rollout", async () => {
    const { hook } = await share("a");
    const rollout = createDirectRolloutAdapter({
      controlPlaneTenantId: CP,
      getControlPlaneAdapters: async () => cp,
      getAdapters: async () => tenant,
    });
    await rollout.syncDefaults(T1);
    expect(await hookIds()).toEqual([hook.hook_id]);
    await cp.hooks.remove(CP, hook.hook_id);
    const result = await rollout.syncDefaults(T1);
    expect(result.withdrawnHooks).toEqual({ hooks: 1, code: 1 });
    expect(await hookIds()).toEqual([]);
  });

  it("never touches the tenant's own rows, even those that name the synced code", async () => {
    const { hook, action } = await share("a");
    await sync();
    const ownAction = await tenant.actions.create(T1, {
      name: "a",
      code: CODE,
      secrets: [{ name: "KEY", value: "own" }],
    });
    const ownHook = await tenant.hooks.create(T1, {
      trigger_id: TRIGGER,
      enabled: true,
      code_id: ownAction.id,
    });
    const pointing = await tenant.hooks.create(T1, {
      trigger_id: TRIGGER,
      enabled: true,
      code_id: action.id,
    });
    const profile = await tenant.tokenExchangeProfiles?.create(T1, {
      name: "p",
      subject_token_type: "urn:example:token",
      type: "custom_authentication",
      action_id: action.id,
    });
    expect(profile).toBeTruthy();
    // The one that names the synced action never ran it: a tenant's own hook
    // only loads the tenant's own code.
    const own = { KEY: "own" };
    const before = await secretsRun();
    expect(before).toHaveLength(2);
    expect(before).toEqual(expect.arrayContaining([own, { KEY: "secret-a" }]));
    const rows = async () => ({
      hooks: (await tenant.hooks.list(T1)).hooks,
      actions: (await tenant.actions.list(T1)).actions,
      profile: await tenant.tokenExchangeProfiles?.get(T1, profile!.id),
    });
    const rowsBefore = await rows();
    expect(rowsBefore.hooks.map((h) => h.hook_id).sort()).toEqual(
      [ownHook.hook_id, pointing.hook_id].sort(),
    );

    await cp.hooks.remove(CP, hook.hook_id);
    await sync();

    expect(await secretsRun()).toEqual([own]);
    expect(await rows()).toEqual(rowsBefore);
  });

  it("leaves a control plane row alone that no sync wrote", async () => {
    await share("a");
    const code = await tenant.hookCode.create(CP, { code: CODE, secrets: {} });
    const local = await tenant.hooks.create(CP, {
      trigger_id: TRIGGER,
      enabled: true,
      code_id: code.id,
    });
    await sync();
    expect(await hookIds()).toContain(local.hook_id);
    expect(await tenant.hookCode.get(CP, code.id)).not.toBeNull();
  });

  describe("removes nothing", () => {
    let shared: Awaited<ReturnType<typeof share>>;
    beforeEach(async () => {
      shared = await share("a");
      await sync();
      await cp.hooks.remove(CP, shared.hook.hook_id);
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    const expectKept = async () => {
      expect(await hookIds()).toContain(shared.hook.hook_id);
      expect(await secretsRun()).toContainEqual({ KEY: "secret-a" });
    };

    it("for a sender that does not state its hook set", async () => {
      const { hookSet: _hookSet, ...older } = await build();
      const result = await apply(older);
      expect(result.withdrawnHooks?.skipped).toMatch(/no hook set/);
      await expectKept();
    });

    it("for a push without hooks", async () => {
      const payload = await build({ hooks: false });
      expect(payload.hookSet).toBeUndefined();
      await apply(payload);
      await expectKept();
    });

    it("when the payload lost a hook or its code on the way", async () => {
      await share("b");
      const payload = await build();
      for (const broken of [
        { ...payload, hooks: [] },
        { ...payload, actions: [] },
        { ...payload, hookSet: { ...payload.hookSet!, hook_ids: [] } },
      ]) {
        const result = await apply(broken);
        expect(result.withdrawnHooks?.skipped).toMatch(/does not match/);
      }
      await expectKept();
    });

    it("for a malformed hook set, or one from the future", async () => {
      const payload = await build();
      const broken = JSON.parse(JSON.stringify(payload));
      broken.hookSet = { hook_ids: [] };
      expect((await apply(broken)).withdrawnHooks?.skipped).toMatch(
        /malformed/,
      );
      const result = await apply({
        ...payload,
        hookSet: { ...payload.hookSet!, read_at: "2999-01-01T00:00:00.000Z" },
      });
      expect(result.withdrawnHooks?.skipped).toMatch(/future/);
      await expectKept();
    });

    it("when the control plane tenant or its hooks can't be read", async () => {
      const empty = await makeAdapters([]);
      const payload = await buildControlPlaneDefaultsPayload(empty, CP);
      expect(payload.hooks).toEqual([]);
      expect(payload.hookSet).toBeUndefined();
      await apply(payload);
      await expectKept();

      vi.spyOn(cp.hooks, "list").mockRejectedValue(new Error("db down"));
      await expect(build()).rejects.toThrow("db down");
    });

    it("when there are more hooks than a sync reads", async () => {
      // One page of 10,001 hooks at a time, as an adapter lists them.
      const tooMany: DataAdapters["hooks"]["list"] = async (_, params) => {
        const [, op, bound] =
          /^hook_id:([<>])"?(\w+)"?$/.exec(params?.q ?? "") ?? [];
        let ids = Array.from(
          { length: 10_001 },
          (_, i) => `hook_${String(i).padStart(5, "0")}`,
        );
        if (bound) {
          ids = ids.filter((id) => (op === ">" ? id > bound : id < bound));
        }
        if (params?.sort?.sort_order === "desc") ids.reverse();
        const hooks = ids.slice(0, params?.per_page).map((hook_id) => ({
          ...shared.hook,
          hook_id,
        }));
        return { hooks, start: 0, limit: hooks.length, length: hooks.length };
      };
      const payload = await build();

      // In the tenant: the hooks are written, the rest stays.
      const target = { ...tenant, hooks: { ...tenant.hooks, list: tooMany } };
      const result = await apply(payload, target);
      expect(result.hooks.errors).toEqual([
        expect.stringMatching(/^hook set: .*10000/),
      ]);
      expect(result.withdrawnHooks).toMatchObject({ hooks: 0, code: 0 });
      expect(result.withdrawnHooks?.skipped).toBeTruthy();
      await expectKept();
      await expect(apply(payload, target, false)).rejects.toThrow(/10000/);
      await expectKept();

      // In the control plane: there is no payload to apply.
      vi.spyOn(cp.hooks, "list").mockImplementation(tooMany);
      await expect(build()).rejects.toThrow(/10000/);
      await expectKept();
    });

    it("when a hook or its code could not be written, until a sync succeeds", async () => {
      await share("b");
      const failing: DataAdapters = {
        ...tenant,
        actions: {
          ...tenant.actions,
          create: async () => {
            throw new Error("write failed");
          },
        },
      };
      const result = await apply(await build(), failing);
      expect(result.hookCode.errors).toHaveLength(1);
      expect(result.withdrawnHooks?.skipped).toMatch(/could be written/);
      await expectKept();

      expect((await sync()).withdrawnHooks).toEqual({ hooks: 1, code: 1 });
      expect(await secretsRun()).toEqual([{ KEY: "secret-b" }]);
    });
  });

  it("ignores the hooks of a payload older than the last one", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const first = await share("first");
    const older = await build();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await cp.hooks.remove(CP, first.hook.hook_id);
    const second = await share("second");
    await sync();

    // It neither removes the newer hook nor brings back the withdrawn one.
    const result = await apply(older);
    expect(result.withdrawnHooks?.skipped).toMatch(/newer/);
    expect(await hookIds()).toEqual([second.hook.hook_id]);
    expect(await secretsRun()).toEqual([{ KEY: "secret-second" }]);
  });

  describe("an older sync that is still running when a newer one completes", () => {
    /** Runs `newer` once, right before the older sync first writes such a row. */
    function interrupted(
      method: "create" | "remove",
      entity: "hooks" | "actions",
      newer: () => Promise<unknown>,
    ): DataAdapters {
      let ran = false;
      const before = async () => {
        if (ran) return;
        ran = true;
        await newer();
      };
      // The step that comes right before the write in question.
      const get = tenant[entity].get;
      return {
        ...tenant,
        [entity]: {
          ...tenant[entity],
          get: async (tenantId: string, id: string) => {
            const row = await get(tenantId, id);
            if ((method === "create") === !row) await before();
            return row;
          },
        },
      };
    }
    const wait = () => new Promise((resolve) => setTimeout(resolve, 5));

    it("does not remove a hook and code the newer one wrote", async () => {
      const { hook, action } = await share("a");
      await sync();
      await cp.hooks.update(CP, hook.hook_id, { scope: "local" });
      const older = await build();
      await wait();
      await cp.hooks.update(CP, hook.hook_id, { scope: "shared" });
      const newer = await build();

      // The older one has disabled the hook and looks at its code when the
      // newer one runs from start to end.
      const result = await apply(
        older,
        interrupted("remove", "actions", () => apply(newer)),
      );

      expect(result.withdrawnHooks).toMatchObject({ hooks: 0, code: 0 });
      expect(result.withdrawnHooks?.skipped).toMatch(/newer sync/);
      expect(await hookIds()).toEqual([hook.hook_id]);
      expect(await tenant.actions.get(CP, action.id)).not.toBeNull();
      expect(await secretsRun()).toEqual([{ KEY: "secret-a" }]);
    });

    it.each(["actions", "hooks"] as const)(
      "does not bring back a withdrawn hook while writing its %s",
      async (entity) => {
        const { hook, action } = await share("a");
        const older = await build();
        await wait();
        await cp.hooks.remove(CP, hook.hook_id);
        const newer = await build();

        const result = await apply(
          older,
          interrupted("create", entity, () => apply(newer)),
        );

        expect(result.withdrawnHooks?.skipped).toMatch(/newer sync/);
        expect(await hookIds()).toEqual([]);
        expect(await secretsRun()).toEqual([]);
        // Known leftover: code the older sync had already created. No hook
        // leads to it, so it never runs, but no later sync finds it either.
        const code = await tenant.actions.get(CP, action.id);
        expect(code === null).toBe(entity === "actions");
      },
    );
  });

  it("removes no code when a hook moved while the control plane was read", async () => {
    const { hook, action } = await share("a");
    await sync();
    const next = await cp.actions.create(CP, { name: "next", code: CODE });
    const get = cp.actions.get;
    vi.spyOn(cp.actions, "get").mockImplementationOnce(async (...args) => {
      // After the hooks were read, before the code is.
      await cp.hooks.update(CP, hook.hook_id, { code_id: next.id });
      await cp.actions.remove(CP, action.id);
      return get(...args);
    });

    const payload = await build();
    expect(payload.hookSet).toBeUndefined();
    await apply(payload);
    expect(await secretsRun()).toEqual([{ KEY: "secret-a" }]);

    await sync();
    expect(await tenant.actions.get(CP, action.id)).toBeNull();
    expect(await tenant.actions.get(CP, next.id)).not.toBeNull();
  });

  it("stops the hook when removing its code fails, and finishes next time", async () => {
    const { hook, action } = await share("a");
    await sync();
    await cp.hooks.remove(CP, hook.hook_id);
    const failing: DataAdapters = {
      ...tenant,
      actions: {
        ...tenant.actions,
        remove: async () => {
          throw new Error("delete failed");
        },
      },
    };

    const result = await apply(await build(), failing);
    expect(result.hookCode.errors).toEqual([
      `remove code ${action.id}: delete failed`,
    ]);
    expect(await secretsRun()).toEqual([]);
    await expect(apply(await build(), failing, false)).rejects.toThrow(
      /delete failed/,
    );

    expect((await sync()).withdrawnHooks).toEqual({ hooks: 1, code: 1 });
    expect(await hookIds()).toEqual([]);
    expect(await tenant.actions.get(CP, action.id)).toBeNull();
  });

  it("keeps the code of a hook that could not be stopped", async () => {
    const { hook, action } = await share("a");
    await sync();
    await cp.hooks.remove(CP, hook.hook_id);
    const result = await apply(await build(), {
      ...tenant,
      hooks: {
        ...tenant.hooks,
        update: async () => {
          throw new Error("update failed");
        },
      },
    });
    expect(result.hooks.errors).toHaveLength(1);
    expect(await tenant.actions.get(CP, action.id)).not.toBeNull();
    expect(await hookIds()).toEqual([hook.hook_id]);
  });
});
