import { beforeEach, describe, expect, it } from "vitest";
import { ErasureBlockService } from "../../src/erasure";
import { journalKey } from "../../src/erasure/journal";
import { Crash, FakeBucket, FakeStorage } from "./fakes";

const TENANT = "tenant-a";

let storage: FakeStorage;
let bucket: FakeBucket;
let time: number;
let service: ErasureBlockService;

/** A new process on the same storage. */
function restart(on = storage) {
  return new ErasureBlockService({
    storage: on,
    bucket,
    tenant_id: TENANT,
    now: () => new Date(time),
  });
}

/** What the platform does when the alarm is due. False: none was set. */
async function ring(): Promise<boolean> {
  if (storage.alarmAt === null) return false;
  storage.alarmAt = null;
  await service.alarm();
  return true;
}

async function intend(subject_id: string, on = service): Promise<string> {
  const result = await on.intend(subject_id);
  if (result.outcome !== "intended") throw new Error(result.reason);
  return result.status.operation_id;
}

function permit(subject_id: string, changes_links = false): string {
  const result = service.openPermit(subject_id, { changes_links });
  if (result.outcome !== "granted") throw new Error(result.reason);
  return result.permit_id;
}

beforeEach(async () => {
  storage = new FakeStorage();
  bucket = new FakeBucket();
  time = Date.parse("2026-01-01T00:00:00.000Z");
  service = restart();
  await service.initialize();
  await service.open();
});

describe("a new erasure block service", () => {
  it("refuses everything until it is initialized and opened", async () => {
    const fresh = restart(new FakeStorage());
    expect(fresh.status()).toBeNull();
    expect(fresh.openPermit("sub_1")).toMatchObject({ reason: "closed" });
    expect(await fresh.intend("sub_1")).toMatchObject({
      reason: "not_initialized",
    });
    expect(await fresh.open()).toMatchObject({ reason: "not_initialized" });

    expect(await fresh.initialize()).toMatchObject({
      outcome: "initialized",
      status: { open: false, traffic_generation: 1, journal: { seq: 0 } },
    });
    expect(fresh.openPermit("sub_1")).toMatchObject({ reason: "closed" });
    expect(await fresh.open()).toEqual({
      outcome: "open",
      traffic_generation: 1,
    });
    expect(fresh.openPermit("sub_1")).toMatchObject({ outcome: "granted" });
  });

  it("can be initialized again without losing anything", async () => {
    await service.decide(await intend("sub_1"));
    const before = service.status();
    expect(await service.initialize()).toEqual({
      outcome: "initialized",
      status: before,
    });
  });

  it("stays closed when its state was lost but a journal exists", async () => {
    await service.decide(await intend("sub_1"));
    const lost = restart(new FakeStorage());
    expect(await lost.initialize()).toEqual({
      outcome: "refused",
      reason: "journal_not_empty",
    });
    expect(lost.status()).toBeNull();
    expect(lost.openPermit("sub_2")).toMatchObject({ reason: "closed" });
  });

  it("refuses to run for another tenant", () => {
    expect(
      () => new ErasureBlockService({ storage, bucket, tenant_id: "tenant-b" }),
    ).toThrow(/another tenant/);
  });
});

describe("intent and permits", () => {
  it("blocks the subject at once and only that subject", async () => {
    const held = permit("sub_1");
    expect(service.permitHolds(held)).toBe(true);
    await intend("sub_1");
    expect(service.permitHolds(held)).toBe(false);
    expect(service.openPermit("sub_1")).toMatchObject({ reason: "erasing" });
    expect(service.openPermit("sub_2")).toMatchObject({ outcome: "granted" });
  });

  it("survives a restart and is made once per subject", async () => {
    const operation_id = await intend("sub_1");
    service = restart();
    expect(service.openPermit("sub_1")).toMatchObject({ reason: "erasing" });
    expect(await intend("sub_1")).toBe(operation_id);
  });

  it("can be taken back until an entry is reserved", async () => {
    const first = await intend("sub_1");
    expect(service.withdraw(first)).toBe(true);
    expect(service.openPermit("sub_1")).toMatchObject({ outcome: "granted" });

    const second = await intend("sub_2");
    bucket.nextPut = ["fail"];
    expect(await service.decide(second)).toEqual({ outcome: "pending" });
    expect(service.withdraw(second)).toBe(false);
    await service.alarm();
    expect(service.withdraw(second)).toBe(false);
    expect(service.withdraw("op_unknown")).toBe(false);
  });

  it("refuses an id that could carry personal data", async () => {
    await expect(service.intend("auth2|person@example.com")).rejects.toThrow();
  });

  it("is refused while work may change the links, however old", async () => {
    const linking = permit("sub_1", true);
    const operation_id = await intend("sub_1");
    time += 365 * 24 * 60 * 60_000;
    service = restart();
    expect(service.erasure(operation_id)).toMatchObject({
      links_changing: true,
    });
    expect(await service.decide(operation_id)).toMatchObject({
      reason: "links_changing",
    });
    expect(bucket.objects.size).toBe(0);
    service.closePermit(linking);
    service.closePermit(linking);
    expect(service.erasure(operation_id)).toMatchObject({
      links_changing: false,
    });
    expect(await service.decide(operation_id)).toMatchObject({
      outcome: "journalled",
    });
  });
});

describe("deciding", () => {
  it("numbers and chains the decisions", async () => {
    for (const subject of ["sub_1", "sub_2", "sub_3"]) {
      expect(await service.decide(await intend(subject))).toMatchObject({
        outcome: "journalled",
        status: { subject_id: subject, decision: { entity_id: subject } },
      });
    }
    expect([...bucket.objects.keys()]).toEqual(
      [1, 2, 3].map((seq) => journalKey(TENANT, seq)),
    );
    expect(service.status()).toMatchObject({
      journal: { seq: 3 },
      unsettled: null,
    });
    service.close();
    expect(await service.open()).toMatchObject({ outcome: "open" });
  });

  it("resolves a retry with the first decision", async () => {
    const operation_id = await intend("sub_1");
    const first = await service.decide(operation_id);
    time += 60_000;
    expect(await restart().decide(operation_id)).toEqual(first);
    expect(bucket.puts).toBe(1);
  });

  it("gives concurrent decisions a position each, without gaps", async () => {
    const subjects = Array.from({ length: 8 }, (_, i) => `sub_${i}`);
    const operations = await Promise.all(subjects.map((id) => intend(id)));
    // Every one of them twice.
    const results = await Promise.all(
      [...operations, ...operations].map((id) => service.decide(id)),
    );
    const seqs = results.map((result) =>
      result.outcome === "journalled" ? result.status.decision?.journal_seq : 0,
    );
    expect(seqs.slice(0, 8)).toEqual(seqs.slice(8));
    expect([...new Set(seqs)].sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(bucket.objects.size).toBe(8);
    service.close();
    expect(await service.open()).toMatchObject({ outcome: "open" });
  });

  it("refuses while closed and for an unknown operation", async () => {
    const operation_id = await intend("sub_1");
    service.close();
    expect(await service.decide(operation_id)).toMatchObject({
      reason: "closed",
    });
    expect(await service.decide("op_unknown")).toMatchObject({
      reason: "unknown_operation",
    });
    expect(bucket.puts).toBe(0);
  });

  it.each(["fail", "lost", "ignore"] as const)(
    "keeps the position and the entry when a write is uncertain (%s)",
    async (fault) => {
      const first = await intend("sub_1");
      const second = await intend("sub_2");
      bucket.nextPut = [fault];
      bucket.failGets = 1;
      expect(await service.decide(first)).toEqual({ outcome: "pending" });

      expect(service.erasure(first)?.decision).toBeNull();
      expect(service.status()).toMatchObject({
        journal: { seq: 0 },
        unsettled: { operation_id: first, seq: 1, attempts: 1 },
      });
      expect(service.openPermit("sub_1")).toMatchObject({ reason: "erasing" });
      expect(storage.alarmAt).toBeGreaterThan(time);

      // Time passes, and another decision comes first. The entry is the same
      // and keeps its position.
      time += 60_000;
      service = restart();
      expect(await service.decide(second)).toMatchObject({
        status: { decision: { journal_seq: 2 } },
      });
      expect(service.erasure(first)?.decision).toMatchObject({
        journal_seq: 1,
        decided_at: "2026-01-01T00:00:00.000Z",
      });
      service.close();
      expect(await service.open()).toMatchObject({ outcome: "open" });
    },
  );

  it("refuses, and does not wait, while links change behind another decision", async () => {
    const linking = permit("sub_2", true);
    const first = await intend("sub_1");
    const second = await intend("sub_2");
    // The second is asked for while the first is being written, and the linking
    // work ends before the first is done.
    let two: ReturnType<typeof service.decide> | null = null;
    bucket.beforeGet = () => {
      bucket.beforeGet = () => {};
      two = service.decide(second);
      service.closePermit(linking);
    };
    const one = await service.decide(first);
    expect(one).toMatchObject({ outcome: "journalled" });
    expect(await two).toEqual({
      outcome: "refused",
      reason: "links_changing",
    });
    expect(service.erasure(second)).toMatchObject({
      decision: null,
      links_changing: false,
    });
  });

  it("tells a decision that nothing is reserved for it", async () => {
    const first = await intend("sub_1");
    const second = await intend("sub_2");
    bucket.nextPut = ["fail", "fail"];
    // Both while the first is being written, and when it is tried again.
    const results = await Promise.all([
      service.decide(first),
      service.decide(second),
    ]);
    const refused = { outcome: "refused", reason: "another_decision_pending" };
    expect(results).toEqual([{ outcome: "pending" }, refused]);
    expect(await service.decide(second)).toEqual(refused);

    // The alarm completes the first and leaves the second to its caller.
    await ring();
    expect(service.erasure(first)?.decision).not.toBeNull();
    expect(service.erasure(second)?.decision).toBeNull();
    expect(service.openPermit("sub_2")).toMatchObject({ reason: "erasing" });
    expect(service.status()).toMatchObject({ unsettled: null });
    expect(await service.decide(second)).toMatchObject({
      status: { decision: { journal_seq: 2 } },
    });
  });

  it("stays pending when the entry can't be read back", async () => {
    const operation_id = await intend("sub_1");
    bucket.failGets = 1;
    expect(await service.decide(operation_id)).toEqual({ outcome: "pending" });
    expect(service.erasure(operation_id)?.decision).toBeNull();
  });

  it("accepts a write that lands after it was seen to be missing", async () => {
    const operation_id = await intend("sub_1");
    bucket.nextPut = ["late", "ignore"];
    expect(await service.decide(operation_id)).toEqual({ outcome: "pending" });
    expect(await service.decide(operation_id)).toEqual({ outcome: "pending" });
    expect(service.withdraw(operation_id)).toBe(false);
    expect(service.openPermit("sub_1")).toMatchObject({ reason: "erasing" });

    bucket.land();
    time += 60_000;
    expect(await restart().decide(operation_id)).toMatchObject({
      status: {
        decision: { journal_seq: 1, decided_at: "2026-01-01T00:00:00.000Z" },
      },
    });
    expect(bucket.objects.size).toBe(1);
  });

  it("retries from the alarm with growing pauses", async () => {
    const operation_id = await intend("sub_1");
    const pauses: number[] = [];
    bucket.nextPut = Array.from({ length: 10 }, () => "fail" as const);
    await service.decide(operation_id);
    for (let i = 0; i < 9; i++) {
      pauses.push(storage.alarmAt! - time);
      time = storage.alarmAt!;
      service = restart();
      await service.alarm();
    }
    expect(pauses.slice(0, 3)).toEqual([30_000, 60_000, 120_000]);
    expect(Math.max(...pauses)).toBe(60 * 60_000);
    await service.alarm();
    expect(service.erasure(operation_id)?.decision).not.toBeNull();
    // Nothing left to do: no new attempt and no new alarm.
    const puts = bucket.puts;
    storage.alarmAt = null;
    await service.alarm();
    expect(bucket.puts).toBe(puts);
    expect(storage.alarmAt).toBeNull();
  });

  it("keeps an alarm when one goes off during an attempt that fails", async () => {
    const operation_id = await intend("sub_1");
    bucket.nextPut = ["fail"];
    let rung: Promise<boolean> | null = null;
    bucket.beforeGet = () => {
      bucket.beforeGet = () => {};
      rung = ring();
    };
    expect(await service.decide(operation_id)).toEqual({ outcome: "pending" });
    expect(await rung).toBe(true);
    expect(bucket.puts).toBe(1);
    expect(storage.alarmAt).toBe(time + 30_000);

    await ring();
    expect(service.erasure(operation_id)?.decision).not.toBeNull();
  });

  it("does not put off the next attempt by the time the last one took", async () => {
    const operation_id = await intend("sub_1");
    bucket.nextPut = ["fail", "fail"];
    await service.decide(operation_id);
    time = storage.alarmAt!;
    const due = time + 60_000;
    bucket.beforeGet = () => {
      time += 50_000;
    };
    await ring();
    expect(storage.alarmAt).toBe(due);
  });

  it("reserves nothing when the alarm can't be set", async () => {
    const operation_id = await intend("sub_1");
    storage.before = (step) => {
      if (step === "setAlarm") throw new Crash(step);
    };
    await expect(service.decide(operation_id)).rejects.toThrow(Crash);
    expect(service.status()).toMatchObject({ unsettled: null });
    expect(service.openPermit("sub_1")).toMatchObject({ reason: "erasing" });
    expect(bucket.puts).toBe(0);
  });

  it("sets a new alarm after waiting for another decision", async () => {
    const first = await intend("sub_1");
    const second = await intend("sub_2");
    // The alarm goes off while the first is written, and can't be set again.
    bucket.beforeGet = () => {
      bucket.beforeGet = () => {};
      storage.alarmAt = null;
      storage.before = (step) => {
        if (step === "setAlarm") throw new Crash(step);
      };
    };
    const [one, two] = await Promise.allSettled([
      service.decide(first),
      service.decide(second),
    ]);
    expect(one).toMatchObject({ value: { outcome: "journalled" } });
    expect(two).toMatchObject({ status: "rejected" });
    expect(service.status()).toMatchObject({
      journal: { seq: 1 },
      unsettled: null,
    });
  });

  it("settles a reserved entry that was caught by a close", async () => {
    const operation_id = await intend("sub_1");
    bucket.nextPut = ["lost"];
    bucket.failGets = 1;
    await service.decide(operation_id);
    service.close();
    expect(await service.open()).toMatchObject({
      reason: "unsettled_decision",
    });
    expect(await service.decide(operation_id)).toMatchObject({
      outcome: "journalled",
    });
    expect(service.status()).toMatchObject({ open: false });
    expect(await service.open()).toMatchObject({ outcome: "open" });
  });
});

describe("a foreign entry at the next position", () => {
  it.each([false, true])(
    "closes the tenant for good (lock: %s)",
    async (locked) => {
      bucket.locked = locked;
      const operation_id = await intend("sub_1");
      const held = permit("sub_2");
      bucket.set(journalKey(TENANT, 1), "{}");
      expect(await service.decide(operation_id)).toMatchObject({
        reason: "journal_mismatch",
      });
      expect(bucket.text(journalKey(TENANT, 1))).toBe("{}");
      expect(service.status()).toMatchObject({ open: false });
      expect(service.permitHolds(held)).toBe(false);

      service = restart();
      service.closePermit(held);
      const status = service.status();
      expect(status).toMatchObject({ unsettled: { seq: 1, mismatch: true } });
      for (const operation of [operation_id, await intend("sub_3")]) {
        expect(await service.decide(operation)).toMatchObject({
          reason: "journal_mismatch",
        });
      }
      expect(await service.open()).toMatchObject({
        reason: "journal_mismatch",
      });
      expect(service.withdraw(operation_id)).toBe(false);

      // The alarm of the attempt goes off once, and that is the end of it.
      expect(await ring()).toBe(true);
      expect(await ring()).toBe(false);
      expect(bucket.puts).toBe(1);
      expect(service.status()).toEqual(status);
    },
  );

  it("is what an old copy of the service's own state runs into", async () => {
    const copy = new FakeStorage();
    const old = restart(copy);
    copy.sql.exec(
      `INSERT INTO tenant VALUES (1, ?, 1, 1, 0, NULL, 0, NULL)`,
      TENANT,
    );
    await service.decide(await intend("sub_1"));

    expect(await old.decide(await intend("sub_2", old))).toMatchObject({
      reason: "journal_mismatch",
    });
    expect(old.status()).toMatchObject({ open: false });
    expect(bucket.objects.size).toBe(1);
  });
});

describe("opening", () => {
  beforeEach(async () => {
    for (const id of ["sub_1", "sub_2", "sub_3"]) {
      await service.decide(await intend(id));
    }
    service.close();
  });

  it("raises the generation per close, so earlier permits never hold", async () => {
    await service.open();
    const held = permit("sub_9");
    service.close();
    expect(await service.open()).toMatchObject({ reason: "open_permits" });
    expect(service.permitHolds(held)).toBe(false);
    service.closePermit(held);
    expect(await service.open()).toEqual({
      outcome: "open",
      traffic_generation: 3,
    });
    expect(service.permitHolds(held)).toBe(false);
  });

  it.each([
    ["gap", (key: string) => bucket.objects.delete(key)],
    ["broken_chain", (key: string) => bucket.set(key, "{}")],
  ])("stays closed on a journal with a %s", async (reason, damage) => {
    for (const seq of [1, 2, 3]) {
      const key = journalKey(TENANT, seq);
      const body = bucket.text(key);
      damage(key);
      expect(await service.open()).toEqual({ outcome: "refused", reason });
      expect(service.status()).toMatchObject({ open: false });
      bucket.set(key, body);
    }
    expect(await service.open()).toMatchObject({ outcome: "open" });
  });

  it("stays closed on an entry it does not know", async () => {
    bucket.set(journalKey(TENANT, 4), "{}");
    expect(await service.open()).toMatchObject({ reason: "unexpected_entry" });
  });

  it("stays closed when R2 fails", async () => {
    bucket.failGets = 1;
    await expect(service.open()).rejects.toThrow(Crash);
    expect(service.status()).toMatchObject({ open: false });
  });

  it("reads a long journal in steps, also across restarts", async () => {
    expect(await service.open({ limit: 1 })).toEqual({
      outcome: "verifying",
      seq: 1,
    });
    service = restart();
    expect(await service.open({ limit: 1 })).toMatchObject({ seq: 2 });
    expect(service.openPermit("sub_9")).toMatchObject({ reason: "closed" });
    expect(await service.open({ limit: 1 })).toMatchObject({ outcome: "open" });
  });

  it("starts over after a close", async () => {
    await service.open({ limit: 2 });
    service.close();
    expect(await service.open({ limit: 1 })).toMatchObject({ seq: 1 });
  });

  it("does not open past a close that came while it was reading", async () => {
    bucket.beforeGet = () => {
      bucket.beforeGet = () => {};
      service.close();
    };
    expect(await service.open()).toMatchObject({ reason: "changed" });
    expect(service.status()).toMatchObject({ open: false });
  });
});

describe("the states of an erasure", () => {
  it("are confirmed one at a time and in order", async () => {
    const held = permit("sub_1");
    const id = await intend("sub_1");
    expect(service.confirmBlockEffective(id)).toMatchObject({
      reason: "too_early",
    });
    await service.decide(id);
    expect(service.erasure(id)).toMatchObject({
      decision: { journal_seq: 1 },
      block_effective_at: null,
      live_erased_at: null,
      recovery_passed_at: null,
    });

    // Work that began before the intent is still running.
    expect(service.confirmBlockEffective(id)).toMatchObject({
      reason: "open_permits",
    });
    service.closePermit(held);
    expect(service.confirmLiveErased(id)).toMatchObject({
      reason: "too_early",
    });
    time += 1000;
    expect(service.confirmBlockEffective(id)).toMatchObject({
      status: {
        block_effective_at: "2026-01-01T00:00:01.000Z",
        live_erased_at: null,
      },
    });
    time += 1000;
    const erased = service.confirmLiveErased(id);
    expect(erased).toMatchObject({
      status: {
        live_erased_at: "2026-01-01T00:00:02.000Z",
        recovery_passed_at: null,
      },
    });

    time += 1000;
    expect(service.confirmLiveErased(id)).toEqual(erased);
    expect(service.confirmLiveErased("op_unknown")).toMatchObject({
      reason: "unknown_operation",
    });
    expect(service.openPermit("sub_1")).toMatchObject({ reason: "erasing" });
  });
});

describe("a crash at every durable step", () => {
  /** Run the whole flow, and crash before step `n`. Returns the step's name. */
  async function runUntil(n: number): Promise<string | null> {
    let count = 0;
    let crashedAt: string | null = null;
    const step = (name: string) => {
      // Once it has crashed the process does nothing more.
      if (crashedAt !== null || count++ === n) {
        crashedAt ??= name;
        throw new Crash(name);
      }
    };
    const flow = restart();
    storage.before = step;
    const { put } = bucket;
    bucket.put = async (...args) => {
      step("before the write to R2");
      await put.apply(bucket, args);
      step("after the write to R2");
    };
    bucket.beforeGet = () => step("before reading back");
    try {
      const id = await intend("sub_1", flow);
      await flow.decide(id);
      flow.confirmBlockEffective(id);
      flow.confirmLiveErased(id);
    } catch (error) {
      if (!(error instanceof Crash)) throw error;
    }
    storage.before = () => {};
    bucket.put = put;
    bucket.beforeGet = () => {};
    return crashedAt;
  }

  it("leaves a state that can be completed, and never an unsafe one", async () => {
    const seen: string[] = [];
    for (let n = 0; ; n++) {
      storage = new FakeStorage();
      bucket = new FakeBucket();
      service = restart();
      await service.initialize();
      await service.open();
      const crashedAt = await runUntil(n);
      if (crashedAt === null) break;
      seen.push(crashedAt);

      service = restart();
      const before = service.status()!;
      if (bucket.objects.size > 0) {
        // The entry is there: the subject is blocked, whatever was recorded.
        expect(service.openPermit("sub_1")).toMatchObject({
          reason: "erasing",
        });
        // And either the service knows, or it knows that it does not.
        expect(before.journal.seq + (before.unsettled ? 1 : 0)).toBe(1);
      }
      // A reserved entry is completed by its alarm, without another caller.
      if (before.unsettled) {
        expect(await ring(), crashedAt).toBe(true);
        expect(service.status()).toMatchObject({
          unsettled: null,
          journal: { seq: 1 },
        });
      }

      const id = await intend("sub_1");
      expect(await service.decide(id)).toMatchObject({
        outcome: "journalled",
      });
      expect(service.confirmBlockEffective(id).outcome).toBe("confirmed");
      expect(service.confirmLiveErased(id).outcome).toBe("confirmed");
      expect([...bucket.objects.keys()]).toEqual([journalKey(TENANT, 1)]);
      service.close();
      expect(await service.open(), crashedAt).toMatchObject({
        outcome: "open",
      });
    }
    expect(seen).toEqual([
      "INSERT INTO operations",
      "sync",
      "setAlarm",
      "INSERT INTO reservation",
      "UPDATE reservation SET",
      "setAlarm",
      "sync",
      "before the write to R2",
      "after the write to R2",
      "before reading back",
      "UPDATE operations SET",
      "UPDATE tenant SET",
      "DELETE FROM reservation",
      "sync",
      "UPDATE operations SET",
      "UPDATE operations SET",
    ]);
  });
});
