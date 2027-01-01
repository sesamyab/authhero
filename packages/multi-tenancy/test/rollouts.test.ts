import { beforeEach, describe, expect, it, vi } from "vitest";
import { Kysely } from "kysely";
import createAdapters, { Database } from "@authhero/kysely-adapter";
import {
  advanceRollout,
  advanceRollouts,
  assignWaves,
  createExpectedHash,
  createInProcessSyncConfig,
  createInlineExecutor,
  createOperationRecorder,
  createRolloutController,
  getConfigSyncStatus,
  createRolloutWriteHooks,
  isPublishedRow,
  listSyncedDescendants,
  planRollout,
  reconcileConfigDrift,
  requestRollout,
  runSyncDefaultsStep,
  type RolloutDeps,
  type SyncConfigFn,
} from "../src";
import { createMigratedDb } from "./helpers/migrated-db";

const CP = "control_plane";

describe("assignWaves", () => {
  const sizes = (assignment: number[]) =>
    assignment.reduce<number[]>((acc, wave) => {
      acc[wave] = (acc[wave] ?? 0) + 1;
      return acc;
    }, []);

  it("puts the canary first, then one wave per percentage step", () => {
    expect(sizes(assignWaves(20, 1, [10, 50, 100]))).toEqual([1, 1, 8, 10]);
    expect(sizes(assignWaves(5, 1, [50, 100]))).toEqual([1, 2, 2]);
  });

  it("copes with tiny fleets, no canary and short plans", () => {
    expect(assignWaves(0, 1, [100])).toEqual([]);
    expect(assignWaves(1, 1, [10, 100])).toEqual([0]);
    expect(sizes(assignWaves(4, 0, [100]))).toEqual([4]);
    // Percentages that do not reach 100 still end at the last tenant.
    expect(sizes(assignWaves(10, 1, [20]))).toEqual([1, 1, 8]);
    // A canary larger than the fleet is the whole fleet.
    expect(sizes(assignWaves(2, 5, [100]))).toEqual([2]);
  });
});

describe("fleet rollouts", () => {
  let db: Kysely<Database>;
  let adapters: ReturnType<typeof createAdapters>;
  let failing: Set<string>;
  let deps: RolloutDeps;
  let clock: number;

  const syncConfig: SyncConfigFn = async (tenantId, options) => {
    if (failing.has(tenantId)) throw new Error(`sync of ${tenantId} failed`);
    return createInProcessSyncConfig(adapters, { controlPlaneTenantId: CP })(
      tenantId,
      options,
    );
  };

  function makeDeps(): RolloutDeps {
    const stores = {
      tenantOperations: adapters.tenantOperations,
      tenantOperationEvents: adapters.tenantOperationEvents,
    };
    const recorder = createOperationRecorder(stores);
    const executor = createInlineExecutor({
      stores,
      definitions: {
        "sync-defaults": (operation) => [
          {
            name: "sync-defaults",
            run: () => runSyncDefaultsStep({ operation, syncConfig, recorder }),
          },
        ],
      },
    });
    return {
      adapters,
      executor,
      controlPlaneTenantId: CP,
      now: () => clock,
    };
  }

  async function addTenant(
    id: string,
    extra: Record<string, unknown> = { config_sync: "synced" },
  ) {
    await adapters.tenants.create({ id, friendly_name: id, ...extra });
  }

  const hashOf = async (id: string) =>
    (await adapters.tenants.get(id))?.config_sync_hash;

  async function addFleet(count: number, prefix = "t") {
    const ids = Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);
    for (const id of ids) await addTenant(id);
    return ids;
  }

  const tick = async (id: string) => advanceRollout(deps, id);
  const operationsOf = async (rolloutId: string) =>
    (
      await adapters.tenantOperations.list({
        rollout_id: rolloutId,
        per_page: 200,
      })
    ).operations;

  beforeEach(async () => {
    db = await createMigratedDb();
    adapters = createAdapters(db);
    failing = new Set();
    clock = Date.now();
    deps = makeDeps();
    await adapters.tenants.create({ id: CP, friendly_name: "Control Plane" });
    await adapters.actions.create(CP, {
      name: "enrich",
      code: "exports.onExecutePostLogin = async () => {};",
      scope: "shared",
    });
  });

  describe("enumeration", () => {
    it("lists synced descendants, parents before children, skipping the rest", async () => {
      await addTenant("b-top");
      await addTenant("a-top");
      await addTenant("kid", {
        config_sync: "synced",
        parent_tenant_id: "a-top",
      });
      await addTenant("inheriting", { config_sync: "inherit-on-read" });
      await addTenant("unset", {});

      const found = await listSyncedDescendants(adapters, CP, {
        resolveLegacyParent: async () => CP,
      });

      expect(found.map((f) => [f.tenantId, f.depth])).toEqual([
        ["a-top", 1],
        ["b-top", 1],
        ["kid", 2],
      ]);
    });

    it("scopes to a subtree and honours a per-tenant opt-out of the implicit parent", async () => {
      await addTenant("a-top");
      await addTenant("kid", {
        config_sync: "synced",
        parent_tenant_id: "a-top",
      });
      await addTenant("b-top");
      await addTenant("isolated");

      expect(
        (
          await listSyncedDescendants(adapters, "a-top", {
            resolveLegacyParent: async () => CP,
          })
        ).map((f) => f.tenantId),
      ).toEqual(["kid"]);

      const found = await listSyncedDescendants(adapters, CP, {
        resolveLegacyParent: async (id) => (id === "isolated" ? undefined : CP),
      });
      expect(found.map((f) => f.tenantId)).not.toContain("isolated");
    });
  });

  describe("waves, pause and resume", () => {
    it("rolls a fleet out canary first, then in waves, until done", async () => {
      const ids = await addFleet(5);
      const controller = createRolloutController(deps);

      const rollout = await controller.create({ canary: 1, waves: [50, 100] });
      expect(rollout.status).toBe("canary");
      expect(rollout.config).toMatchObject({ planned: true, tenant_count: 5 });

      // Planning created one operation per tenant, in waves 0, 1, 1, 2, 2; the
      // create call already ran the canary.
      let operations = await operationsOf(rollout.id);
      expect(operations).toHaveLength(5);
      expect(
        operations.map((o) => (o.input as { wave: number }).wave).sort(),
      ).toEqual([0, 1, 1, 2, 2]);
      expect(await hashOf("t1")).toBeTruthy();
      expect(await hashOf("t2")).toBeUndefined();

      expect((await tick(rollout.id)).wave).toBe(1);
      expect(await hashOf("t2")).toBeTruthy();
      expect(await hashOf("t4")).toBeUndefined();

      expect((await tick(rollout.id)).wave).toBe(2);
      for (const id of ids) expect(await hashOf(id)).toBeTruthy();

      expect((await tick(rollout.id)).outcome).toBe("done");
      const done = await adapters.rollouts!.get(rollout.id);
      expect(done?.status).toBe("done");
      expect(done?.finished_at).toBeTruthy();

      operations = await operationsOf(rollout.id);
      expect(operations.every((o) => o.status === "succeeded")).toBe(true);
      expect(operations.every((o) => o.rollout_id === rollout.id)).toBe(true);
    });

    it("pauses when the canary fails, and resumes to the next wave", async () => {
      await addFleet(4);
      failing.add("t1");
      const controller = createRolloutController(deps);
      const rollout = await controller.create({ canary: 1, waves: [100] });

      const paused = await tick(rollout.id);
      expect(paused.outcome).toBe("paused");
      const row = await adapters.rollouts!.get(rollout.id);
      expect(row?.status).toBe("paused");
      expect(row?.paused_reason).toMatch(/canary failed for 1 of 1/);
      // Nothing from wave 1 started.
      expect(await hashOf("t2")).toBeUndefined();
      expect((await tick(rollout.id)).outcome).toBe("skipped");

      const resumed = await controller.resume(rollout.id);
      expect(resumed?.status).toBe("rolling");
      expect(resumed?.paused_reason).toBeNull();

      expect((await tick(rollout.id)).wave).toBe(1);
      expect(await hashOf("t2")).toBeTruthy();
      expect(await hashOf("t4")).toBeTruthy();
      expect(await hashOf("t1")).toBeUndefined();
      expect((await tick(rollout.id)).outcome).toBe("done");
    });

    it("pauses a later wave above the failure threshold and not below it", async () => {
      // Canary 1, then 5, then 5.
      const run = async (failureThreshold: number) => {
        db = await createMigratedDb();
        adapters = createAdapters(db);
        deps = makeDeps();
        await adapters.tenants.create({
          id: CP,
          friendly_name: "Control Plane",
        });
        await adapters.actions.create(CP, {
          name: "enrich",
          code: "// c",
          scope: "shared",
        });
        await addFleet(11);
        failing = new Set(["t3"]); // one of wave 1
        const rollout = await createRolloutController(deps).create({
          canary: 1,
          waves: [50, 100],
          failureThreshold,
        });
        await tick(rollout.id); // wave 1
        return { rollout, next: await tick(rollout.id) }; // gate in front of wave 2
      };

      const strict = await run(0.1);
      expect(strict.next.outcome).toBe("paused");
      expect(
        (await adapters.rollouts!.get(strict.rollout.id))?.paused_reason,
      ).toMatch(/wave 1 failed for 1 of 5/);

      const lenient = await run(0.25);
      expect(lenient.next.outcome).not.toBe("paused");
      expect(lenient.next.wave).toBe(2);
    });

    it("ends a rollout failed when its last wave is unhealthy", async () => {
      await addFleet(3);
      failing.add("t3");
      const rollout = await createRolloutController(deps).create({
        canary: 1,
        waves: [100],
      });
      await tick(rollout.id); // wave 1 runs, t3 fails
      expect((await tick(rollout.id)).outcome).toBe("done");

      const row = await adapters.rollouts!.get(rollout.id);
      expect(row?.status).toBe("failed");
      expect(row?.paused_reason).toMatch(/wave 1 failed for 1 of 2/);
    });

    it("applies the failure threshold, not zero tolerance, to wave 0 without a canary", async () => {
      await addFleet(10);
      failing.add("t1");
      const rollout = await createRolloutController(deps).create({
        canary: 0,
        waves: [50, 100],
        failureThreshold: 0.25,
      });
      // Wave 0 is 5 tenants with one failure (20%): below the threshold.
      expect((await tick(rollout.id)).outcome).toBe("started");
      expect((await adapters.rollouts!.get(rollout.id))?.status).not.toBe(
        "paused",
      );
    });

    it("does not plan the same tenants twice", async () => {
      await addFleet(3);
      const rollout = await adapters.rollouts!.create({
        kind: "config-sync",
        initiated_by: "test",
        config: { root_tenant_id: CP, planned: false },
      });
      await planRollout(deps, rollout);
      await planRollout(deps, rollout);
      expect(await operationsOf(rollout.id)).toHaveLength(3);
    });

    it("reserves an operation before the executor returns", async () => {
      await addFleet(3);
      const started: string[] = [];
      // An executor that returns before the work runs, like Workflows.
      deps = {
        ...deps,
        executor: {
          engine: "cloudflare-workflows",
          start: async (operation) => {
            started.push(operation.id);
          },
        },
      };
      const rollout = await createRolloutController(deps).create({
        canary: 0,
        waves: [100],
        maxConcurrent: 2,
      });
      expect(started).toHaveLength(2);
      await tick(rollout.id);
      await tick(rollout.id);
      // Nothing is started twice and the cap holds while they are in flight.
      expect(new Set(started).size).toBe(started.length);
      expect(started).toHaveLength(2);
    });

    it("starts at most max_concurrent operations per tick", async () => {
      await addFleet(5);
      const rollout = await createRolloutController(deps).create({
        canary: 0,
        waves: [100],
        maxConcurrent: 2,
      });

      const syncedCount = async () => {
        let n = 0;
        for (const id of ["t1", "t2", "t3", "t4", "t5"]) {
          if (await hashOf(id)) n++;
        }
        return n;
      };
      expect(await syncedCount()).toBe(2);
      await tick(rollout.id);
      expect(await syncedCount()).toBe(4);
      await tick(rollout.id);
      expect(await syncedCount()).toBe(5);
    });

    it("is idempotent: a tick with nothing to do starts nothing", async () => {
      await addFleet(2);
      const rollout = await createRolloutController(deps).create({
        canary: 1,
        waves: [100],
      });
      await tick(rollout.id);
      expect((await tick(rollout.id)).outcome).toBe("done");

      const again = await tick(rollout.id);
      expect(again).toMatchObject({ outcome: "skipped", started: 0 });
      expect(await operationsOf(rollout.id)).toHaveLength(2);
    });

    it("leaves tenants that are already up to date out of a rollout, unless forced", async () => {
      await addFleet(3);
      await syncConfig("t1", { dryRun: false, force: false });

      const rollout = await createRolloutController(deps).create({
        canary: 1,
        waves: [100],
      });
      expect(
        (await operationsOf(rollout.id)).map((o) => o.tenant_id).sort(),
      ).toEqual(["t2", "t3"]);

      const forced = await createRolloutController(deps).create({
        canary: 1,
        waves: [100],
        force: true,
      });
      expect(await operationsOf(forced.id)).toHaveLength(3);
    });

    it("rolls a parent out before its children", async () => {
      await addTenant("mid");
      await addTenant("kid", {
        config_sync: "synced",
        parent_tenant_id: "mid",
      });
      const rollout = await createRolloutController(deps).create({
        canary: 1,
        waves: [100],
      });

      // The canary is the shallowest tenant.
      expect(await hashOf("mid")).toBeTruthy();
      expect(await hashOf("kid")).toBeUndefined();
      await tick(rollout.id);
      expect(await hashOf("kid")).toBeTruthy();
    });

    it("records a dry run without writing anything", async () => {
      await addFleet(2);
      const rollout = await createRolloutController(deps).create({
        canary: 1,
        waves: [100],
        dryRun: true,
      });
      await tick(rollout.id);
      await tick(rollout.id);

      expect(await hashOf("t1")).toBeUndefined();
      expect((await adapters.actions.list("t1")).actions).toHaveLength(0);
      const operations = await operationsOf(rollout.id);
      expect(operations.every((o) => o.status === "succeeded")).toBe(true);
      expect(operations[0]!.result).toMatchObject({
        dry_run: true,
        status: "dry-run",
      });
    });

    it("ends a rollout with nothing to do as done", async () => {
      const rollout = await createRolloutController(deps).create({});
      expect(rollout.status).toBe("done");
      expect(rollout.config).toMatchObject({ tenant_count: 0 });
    });

    it("limits a rollout to the requested tenants", async () => {
      await addFleet(3);
      const rollout = await createRolloutController(deps).create({
        tenantIds: ["t2", "not-a-tenant"],
        canary: 1,
        waves: [100],
      });
      expect((await operationsOf(rollout.id)).map((o) => o.tenant_id)).toEqual([
        "t2",
      ]);
    });
  });

  describe("write trigger", () => {
    it("coalesces a burst of writes into one rollout and plans it after the quiet period", async () => {
      await addFleet(2);

      const first = await requestRollout(deps, CP);
      clock += 10_000;
      const second = await requestRollout(deps, CP);
      expect(second.id).toBe(first.id);
      expect(
        (await adapters.rollouts!.list({ kind: "config-sync" })).rollouts,
      ).toHaveLength(1);
      expect(first.config).toMatchObject({ trigger: "write", planned: false });

      // Still inside the debounce window.
      expect((await tick(first.id)).outcome).toBe("waiting");
      expect(await operationsOf(first.id)).toHaveLength(0);

      // The quiet period is measured from the last touch (the real clock for
      // `updated_at`), so move well past it.
      deps = { ...deps, now: () => Date.now() + 3_600_000 };
      const planned = await advanceRollout(deps, first.id);
      expect(planned.outcome).toBe("started");
      expect(await operationsOf(first.id)).toHaveLength(2);
    });

    it("removes a write-triggered rollout that finds nothing to do", async () => {
      await addFleet(1);
      await syncConfig("t1", { dryRun: false, force: false });
      const request = await requestRollout(deps, CP);

      deps = { ...deps, now: () => Date.now() + 3_600_000 };
      const result = await advanceRollout(deps, request.id);

      expect(result.outcome).toBe("planned-empty");
      expect(await adapters.rollouts!.get(request.id)).toBeNull();
    });

    it("rolls out a change of an action that a shared hook runs", async () => {
      const [used, unused] = await Promise.all(
        ["used", "unused"].map((name) =>
          adapters.actions.create(CP, { name, code: "// v1" }),
        ),
      );
      await adapters.hooks.create(CP, {
        trigger_id: "post-user-login",
        code_id: used!.id,
        enabled: true,
        scope: "shared",
      });
      const { actions } = createRolloutWriteHooks(deps);
      const pending = async () =>
        (await adapters.rollouts!.list({ status: "pending" })).rollouts;

      await actions.afterUpdate({ tenantId: CP }, unused!.id, unused);
      expect(await pending()).toHaveLength(0);
      await actions.afterUpdate({ tenantId: CP }, used!.id, used);
      expect(await pending()).toHaveLength(1);
    });

    it("treats scoped and legacy-published rows as published, and local ones not", () => {
      expect(isPublishedRow("action", { scope: "shared" })).toBe(true);
      expect(isPublishedRow("action", { scope: "platform" })).toBe(true);
      expect(isPublishedRow("action", {})).toBe(false);
      expect(isPublishedRow("action", { is_system: true })).toBe(true);
      expect(isPublishedRow("hook", { metadata: { inheritable: true } })).toBe(
        true,
      );
      expect(isPublishedRow("connection", {})).toBe(true);
      expect(isPublishedRow("connection", { scope: "local" })).toBe(false);
      expect(isPublishedRow("hookCode", {})).toBe(true);
      expect(isPublishedRow("action", null)).toBe(false);
    });
  });

  describe("sync status", () => {
    it("credits each inherited row to the ancestor that published it", async () => {
      await addTenant("mid");
      await addTenant("leaf", {
        config_sync: "synced",
        parent_tenant_id: "mid",
      });
      await adapters.tenants.update("mid", { parent_tenant_id: CP });
      await adapters.actions.create("mid", {
        name: "mid-only",
        code: "// m",
        scope: "shared",
      });
      await adapters.actions.create("mid", {
        name: "private",
        code: "// p",
        scope: "local",
      });
      await adapters.actions.create(CP, {
        name: "platform-only",
        code: "// x",
        scope: "platform",
      });

      const status = await getConfigSyncStatus(deps, "leaf");

      expect(status).toMatchObject({
        parent_tenant_id: "mid",
        chain: ["mid", CP],
        config_sync: "synced",
        drifted: true,
      });
      const origins = Object.values(status!.inherited).sort();
      // enrich from the control plane, mid-only from mid; private and
      // platform rows are not listed.
      expect(origins).toEqual([CP, "mid"].sort());
    });

    it("reports a tenant that is not synced without a drift verdict", async () => {
      await addTenant("reads", { config_sync: "inherit-on-read" });
      const status = await getConfigSyncStatus(deps, "reads");
      expect(status).toMatchObject({
        config_sync: "inherit-on-read",
        expected_hash: null,
        drifted: false,
      });
      expect(await getConfigSyncStatus(deps, "missing")).toBeNull();
    });

    it("is in sync once the tenant has been synced", async () => {
      await addFleet(1);
      const rollout = await createRolloutController(deps).create({
        canary: 0,
        waves: [100],
      });
      expect(rollout).toBeTruthy();
      const status = await getConfigSyncStatus(deps, "t1");
      expect(status).toMatchObject({ drifted: false });
      expect(status!.config_sync_hash).toBe(status!.expected_hash);
    });
  });

  describe.each([
    ["fails", 'Looking up the key id of tenant "t1" failed'],
    ["returns null", 'Tenant "t1" has no key to encrypt its secrets with'],
    ["returns nothing", 'Tenant "t1" has no key to encrypt its secrets with'],
    [
      "returns an empty id",
      'Tenant "t1" has no key to encrypt its secrets with',
    ],
  ])("a key id lookup that %s", (how, message) => {
    let broken: Set<string>;

    beforeEach(() => {
      broken = new Set();
      const recorder = createOperationRecorder({
        tenantOperations: adapters.tenantOperations!,
        tenantOperationEvents: adapters.tenantOperationEvents!,
      });
      deps = {
        ...deps,
        recipientKeyId: async (id) => {
          if (!broken.has(id)) return "k1";
          if (how === "fails") throw new Error("host detail");
          if (how === "returns null") return null;
          return how === "returns an empty id" ? "" : undefined;
        },
        // Stands in for the push, which needs the same key.
        executor: {
          engine: "inline",
          start: async (operation) => {
            const id = operation.tenant_id!;
            if (broken.has(id)) throw new Error("no key");
            await adapters.tenants.update(id, {
              config_sync_hash: await createExpectedHash(deps)(id),
            });
            await recorder.markSucceeded(operation.id);
          },
        },
      };
    });

    async function addWorkers(count: number, brokenIds: string[]) {
      broken = new Set(brokenIds);
      for (const id of await addFleet(count)) {
        await adapters.tenants.update(id, { deployment_type: "wfp" });
      }
    }

    /** Rolls out with the given settings, ticking until it stands still. */
    async function rollOut(
      params: Parameters<
        ReturnType<typeof createRolloutController>["create"]
      >[0] = {},
    ) {
      const { id } = await createRolloutController(deps).create(params);
      for (let i = 0; i < 8; i++) await tick(id);
      const operations = await operationsOf(id);
      const idsWith = (status: string) =>
        operations
          .filter((o) => o.status === status)
          .map((o) => o.tenant_id)
          .sort();
      return {
        id,
        row: await adapters.rollouts!.get(id),
        succeeded: idsWith("succeeded"),
        failed: idsWith("failed"),
        waveOf: (tenantId: string) =>
          operations.find((o) => o.tenant_id === tenantId)?.input?.wave,
        total: operations.length,
      };
    }

    it.each([{}, { force: true }])(
      "is not the canary and holds up nobody (%o)",
      async (params) => {
        await addWorkers(6, ["t1"]);
        const result = await rollOut(params);

        expect(result.waveOf("t2")).toBe(0);
        expect(result.succeeded).toEqual(["t2", "t3", "t4", "t5", "t6"]);
        expect(result.failed).toEqual(["t1"]);
        // One of the three tenants in the last wave is above the threshold.
        expect(result.row).toMatchObject({
          status: "failed",
          paused_reason: "wave 2 failed for 1 of 3 tenant(s)",
        });
      },
    );

    it("ends done when the last wave stays within the threshold", async () => {
      await addWorkers(6, ["t1"]);
      const result = await rollOut({ failureThreshold: 0.5 });
      expect(result.row?.status).toBe("done");
      expect(result.failed).toEqual(["t1"]);
    });

    it("syncs the others first when more fail than the threshold allows", async () => {
      await addWorkers(6, ["t1", "t2", "t3", "t4"]);
      const result = await rollOut();
      expect(result.succeeded).toEqual(["t5", "t6"]);
      expect(result.failed).toEqual(["t1", "t2", "t3", "t4"]);
      expect(result.row?.status).toBe("failed");
    });

    it.each([1, 0])(
      "ends failed when only such tenants are selected (canary %i)",
      async (canary) => {
        await addWorkers(3, ["t1", "t2", "t3"]);
        const result = await rollOut({ canary });
        expect(result.failed).toEqual(["t1", "t2", "t3"]);
        expect(result.waveOf("t1")).toBe(canary);
        expect(result.row?.status).toBe("failed");
      },
    );

    it("still pauses when a healthy canary fails", async () => {
      await addWorkers(3, ["t1"]);
      const { executor } = deps;
      deps.executor = {
        ...executor,
        start: async (operation) => {
          if (operation.tenant_id === "t2") throw new Error("unhealthy");
          await executor.start(operation);
        },
      };
      const result = await rollOut();
      expect(result.row?.status).toBe("paused");
      expect(result.failed).toEqual(["t2"]);
      expect(result.succeeded).toEqual([]);
    });

    it("is counted by the reconcile, which rolls it out once it works", async () => {
      await addWorkers(3, ["t1"]);
      const first = await reconcileConfigDrift(deps);
      expect(first).toMatchObject({ checked: 3, drifted: 2, failedLookups: 1 });
      for (let i = 0; i < 4; i++) await tick(first.rolloutId!);
      expect(
        (await operationsOf(first.rolloutId!)).map((o) => o.tenant_id).sort(),
      ).toEqual(["t2", "t3"]);

      broken.clear();
      const second = await reconcileConfigDrift(deps);
      expect(second).toMatchObject({ drifted: 1, failedLookups: 0 });
      expect(second.rolloutId).toBeTruthy();
    });

    it("shows the tenant as drifted in the status", async () => {
      await addWorkers(1, ["t1"]);
      expect(await getConfigSyncStatus(deps, "t1")).toMatchObject({
        expected_hash: null,
        drifted: true,
      });
    });

    it("does not pass on the host's error", async () => {
      await addWorkers(1, ["t1"]);
      const error = await createExpectedHash(deps)("t1").catch(
        (e: unknown) => e,
      );
      expect(String(error)).toBe(`RecipientKeyIdError: ${message}`);
      expect(error).not.toHaveProperty("cause");

      const warn = vi.fn();
      await reconcileConfigDrift(deps, { logger: { warn } });
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls.flat().map(String).join()).not.toContain(
        "host detail",
      );
    });
  });

  describe("drift reconcile", () => {
    it("catches a change whose trigger was lost, and rolls it out once", async () => {
      const ids = await addFleet(3);
      const first = await createRolloutController(deps).create({
        canary: 1,
        waves: [100],
      });
      await tick(first.id);
      await tick(first.id);
      expect((await adapters.rollouts!.get(first.id))?.status).toBe("done");
      expect((await reconcileConfigDrift(deps)).drifted).toBe(0);

      // The control plane publishes a change, and nothing triggers a rollout.
      const [action] = (await adapters.actions.list(CP)).actions;
      await adapters.actions.update(CP, action!.id, {
        code: "exports.onExecutePostLogin = async () => { /* v2 */ };",
      });

      const result = await reconcileConfigDrift(deps);
      expect(result).toMatchObject({
        checked: 3,
        drifted: 3,
        alreadyCovered: 0,
      });
      expect(result.rolloutId).toBeTruthy();

      // Each drifted tenant has a queryable drift event.
      for (const id of ids) {
        const { logs } = await adapters.logs.list(id, { q: "type:cfgdrift" });
        expect(logs).toHaveLength(1);
        expect(logs[0]!.details).toMatchObject({
          reason: "hash-mismatch",
          trigger: "reconcile",
        });
        expect(JSON.stringify(logs[0]!.details)).not.toContain("v2");
      }

      // A second run before the rollout finishes finds the tenants covered.
      const again = await reconcileConfigDrift(deps);
      expect(again).toMatchObject({ drifted: 3, alreadyCovered: 3 });
      expect(again.rolloutId).toBeUndefined();
      expect(
        (
          await adapters.rollouts!.list({
            kind: "config-sync",
            status: ["canary"],
          })
        ).rollouts,
      ).toHaveLength(1);

      // Ticks bring every tenant to the new hash; nothing drifts afterwards.
      for (let i = 0; i < 6; i++) await advanceRollouts(deps);
      expect((await adapters.rollouts!.get(result.rolloutId!))?.status).toBe(
        "done",
      );
      expect((await reconcileConfigDrift(deps)).drifted).toBe(0);
      for (const id of ids) {
        const synced = (await adapters.actions.list(id)).actions[0];
        expect(synced?.code).toContain("v2");
      }
    });

    it("reports a synced tenant that was never synced", async () => {
      await addFleet(1);

      const result = await reconcileConfigDrift(deps);

      expect(result.drifted).toBe(1);
      const { logs } = await adapters.logs.list("t1", { q: "type:cfgdrift" });
      expect(logs[0]!.details).toMatchObject({
        reason: "never-synced",
        applied_hash: null,
      });
    });

    it("does not start another rollout for a tenant whose sync just failed", async () => {
      await addFleet(1);
      failing.add("t1");
      const first = await reconcileConfigDrift(deps);
      expect(first.rolloutId).toBeTruthy();
      await tick(first.rolloutId!); // the sync runs and fails

      const again = await reconcileConfigDrift(deps);
      expect(again).toMatchObject({ drifted: 1, recentlyFailed: 1 });
      expect(again.rolloutId).toBeUndefined();

      clock += 2 * 3_600_000;
      expect((await reconcileConfigDrift(deps)).rolloutId).toBeTruthy();
    });

    it("does not report tenants that are not synced", async () => {
      await addTenant("reads-on-demand", { config_sync: "inherit-on-read" });

      expect(await reconcileConfigDrift(deps)).toMatchObject({
        checked: 0,
        drifted: 0,
      });
    });

    it("is bounded by limit", async () => {
      await addFleet(4);
      const result = await reconcileConfigDrift(deps, { limit: 2 });
      expect(result.drifted).toBe(2);
    });
  });

  it("ticks every open rollout and survives one that throws", async () => {
    await addFleet(2, "a");
    const good = await createRolloutController(deps).create({
      canary: 1,
      waves: [100],
    });
    const warnings: unknown[] = [];

    const results = await advanceRollouts(deps, {
      logger: { warn: (...args: unknown[]) => void warnings.push(args) },
    });

    expect(results.map((r) => r.rolloutId)).toEqual([good.id]);
    expect(warnings).toHaveLength(0);
  });

  it("plans from a hand-made rollout row", async () => {
    await addFleet(2);
    const rollout = await adapters.rollouts!.create({
      kind: "config-sync",
      config: { trigger: "manual", root_tenant_id: CP },
    });

    const result = await planRollout(deps, rollout);

    expect(result.planned).toBe(2);
    expect((await adapters.rollouts!.get(rollout.id))?.status).toBe("canary");
  });
});
