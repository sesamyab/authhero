import SQLite from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";
import type { UserSubject } from "@authhero/adapter-interfaces";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createErasureStorage,
  migrateToLatest,
  type Database,
} from "@authhero/kysely-adapter";
import { linkSubjects } from "../../../kysely/test/helpers/link-subjects";
import { ErasureBlockService } from "../../src/erasure";
import { Crash, FakeBucket, FakeStorage } from "./fakes";

// One block per row of the rules in apps/docs/architecture/erasure-block-service.md.
// The tenant's database is a real one, so what stops a late write is its SQL.

const TENANT = "tenant-a";
const CLAIM = "claim_aaaaaaaaaaaa";
const OTHER_CLAIM = "claim_bbbbbbbbbbbb";
const OPERATOR = `operator_${"1".repeat(32)}`;
const DECISION = {
  settled_by: OPERATOR,
  reason: "invocation_ended",
} as const;
const YEAR = 365 * 24 * 60 * 60_000;

let image: Buffer;
let sqlite: SQLite.Database;
let db: Kysely<Database>;
let erasure: ReturnType<typeof createErasureStorage>;
let storage: FakeStorage;
let bucket: FakeBucket;
let service: ErasureBlockService;
let time: number;
let a: string;
let b: string;

/** Use this database from now on. An older one acts out a restore. */
function connect(from: Buffer) {
  sqlite = new SQLite(from);
  db = new Kysely<Database>({
    dialect: new SqliteDialect({ database: sqlite }),
  });
  erasure = createErasureStorage(db);
}

function restart(on = storage) {
  return new ErasureBlockService({
    storage: on,
    bucket,
    tenant_id: TENANT,
    now: () => new Date(time),
  });
}

async function installAndOpen() {
  const generation = service.status()?.traffic_generation ?? 0;
  const installed = await erasure.tenantGenerations.install(TENANT, generation);
  return service.open({ installed_generation: installed.traffic_generation });
}

async function installed(): Promise<number> {
  const generations = await erasure.tenantGenerations.get(TENANT);
  return generations?.traffic_generation ?? 0;
}

async function read(subject_id: string): Promise<UserSubject> {
  const subject = await erasure.subjects.get(TENANT, subject_id);
  if (!subject) throw new Error("No such subject");
  return subject;
}

/** What a caller holds once it may begin. */
interface Work {
  permit_id: string;
  traffic_generation: number;
  subjects: UserSubject[];
}

async function begin(first: string, ...rest: string[]): Promise<Work> {
  const subjects: [UserSubject, ...UserSubject[]] = [
    await read(first),
    ...(await Promise.all(rest.map(read))),
  ];
  const result = service.openPermit(subjects);
  if (result.outcome !== "granted") throw new Error(result.reason);
  return { ...result, subjects };
}

/** A protected write of the work: a first key. True if it changed anything. */
async function write(work: Work, purpose = "audit"): Promise<boolean> {
  const [subject] = work.subjects;
  if (!subject) throw new Error("No subject");
  const key_id = `key_${purpose}`;
  const key = await erasure.keys.insertFirst(
    TENANT,
    {
      key_id,
      subject_id: subject.subject_id,
      purpose,
      wrapped_dek: `v1.${"x".repeat(80)}`,
      kek_id: "kek_1",
    },
    {
      auth_generation: subject.auth_generation,
      traffic_generation: work.traffic_generation,
    },
  );
  return key?.key_id === key_id;
}

/** A write that links both subjects of the work. True if it changed anything. */
async function link({ subjects, traffic_generation }: Work): Promise<boolean> {
  const [one, two] = subjects;
  if (!one || !two) throw new Error("Linking takes two subjects");
  return linkSubjects(db, TENANT, traffic_generation, [one, two]);
}

async function intend(subject_id: string): Promise<string> {
  const result = await service.intend(subject_id);
  if (result.outcome !== "intended") throw new Error(result.reason);
  return result.status.operation_id;
}

async function fence(operation_id: string, subject_id: string) {
  const floor = service.erasure(operation_id)?.fence_generation ?? 1;
  const installed_generation = await installed();
  return service.confirmWritesFenced(operation_id, {
    installed_generation,
    subject: await erasure.subjects.raiseGenerations(TENANT, subject_id, floor),
  });
}

/** Report this about the subject, as an answer of the current database. */
async function confirm(operation_id: string, subject: UserSubject | null) {
  return service.confirmWritesFenced(operation_id, {
    installed_generation: await installed(),
    subject,
  });
}

/** Everything up to the confirmation that the block is in effect. */
async function decide(subject_id: string): Promise<string> {
  const id = await intend(subject_id);
  expect(await fence(id, subject_id)).toMatchObject({ outcome: "confirmed" });
  expect(await service.decide(id)).toMatchObject({ outcome: "journalled" });
  return id;
}

beforeAll(async () => {
  const empty = new SQLite(":memory:");
  const database = new Kysely<Database>({
    dialect: new SqliteDialect({ database: empty }),
  });
  await migrateToLatest(database, false);
  image = empty.serialize();
  await database.destroy();
});

beforeEach(async () => {
  connect(image);
  storage = new FakeStorage();
  bucket = new FakeBucket();
  time = Date.parse("2026-01-01T00:00:00.000Z");
  service = restart();
  await service.initialize();
  expect(await installAndOpen()).toMatchObject({ outcome: "open" });
  a = (await erasure.subjects.register(TENANT, "auth2|a")).subject_id;
  b = (await erasure.subjects.register(TENANT, "auth2|b")).subject_id;
});

describe("a holder that disappears before the claim", () => {
  it("holds back neither the decision nor the block", async () => {
    await begin(a);
    service = restart();
    const id = await decide(a);
    expect(service.confirmBlockEffective(id)).toMatchObject({
      outcome: "confirmed",
      status: { unsettled_claims: 0, claims_settled_by_decision: 0 },
    });
  });

  it("can't change anything if it turns up later", async () => {
    const late = await begin(a);
    const id = await decide(a);
    service.confirmBlockEffective(id);
    expect(await write(late)).toBe(false);
    expect(service.claimPermit(late.permit_id, CLAIM)).toMatchObject({
      reason: "erasing",
    });
    expect(service.closePermit(late.permit_id)).toEqual({ outcome: "closed" });
  });
});

describe("a holder that disappears after the claim", () => {
  it("holds back the block, however old, but not the decision", async () => {
    const lost = await begin(a);
    expect(service.claimPermit(lost.permit_id, CLAIM)).toEqual({
      outcome: "granted",
    });
    const id = await decide(a);
    time += 10 * YEAR;
    service = restart();
    await service.alarm();
    expect(service.confirmBlockEffective(id)).toEqual({
      outcome: "refused",
      reason: "unsettled_claims",
    });
    expect(service.confirmLiveErased(id)).toMatchObject({
      reason: "too_early",
    });
    expect(service.erasure(id)).toMatchObject({
      decision: { journal_seq: 1 },
      unsettled_claims: 1,
      block_effective_at: null,
      live_erased_at: null,
      recovery_passed_at: null,
    });
    // Another subject is not affected.
    expect(service.confirmBlockEffective(await decide(b))).toMatchObject({
      outcome: "confirmed",
    });
  });

  it("is settled by a person, with who, when and why", async () => {
    const lost = await begin(a);
    service.claimPermit(lost.permit_id, CLAIM);
    const id = await decide(a);
    expect(service.claims(b)).toEqual([]);
    const claim = {
      permit_id: lost.permit_id,
      subject_ids: [a],
      claimed_at: "2026-01-01T00:00:00.000Z",
    };
    expect(service.claims(a)).toEqual([{ ...claim, settled: null }]);

    time += 60_000;
    const settled = {
      ...claim,
      settled: {
        settled_by: OPERATOR,
        reason: "invocation_ended",
        settled_at: "2026-01-01T00:01:00.000Z",
        holder_returned_at: null,
      },
    };
    expect(service.settleClaim(lost.permit_id, DECISION)).toEqual({
      outcome: "settled",
      claim: settled,
    });
    service = restart();
    expect(service.claims()).toEqual([settled]);
    expect(service.confirmBlockEffective(id)).toMatchObject({
      outcome: "confirmed",
      status: { unsettled_claims: 0, claims_settled_by_decision: 1 },
    });
  });

  it("is not settled by anything that could be personal data or a guess", async () => {
    const { permit_id } = await begin(a);
    service.claimPermit(permit_id, CLAIM);
    for (const settled_by of [
      "person@example.com",
      "auth2|a",
      "Some Name",
      "operator_first_last",
      `operator_${"a".repeat(31)}`,
    ]) {
      expect(() =>
        service.settleClaim(permit_id, { ...DECISION, settled_by }),
      ).toThrow();
    }
    expect(() =>
      service.settleClaim(permit_id, {
        ...DECISION,
        // @ts-expect-error Age is not a reason.
        reason: "timed_out",
      }),
    ).toThrow();
    expect(service.status()).toMatchObject({ unsettled_claims: 1 });
  });
});

describe("a lost answer to a claim", () => {
  it("is resolved by its holder, whether the claim arrived or not", async () => {
    for (const arrived of [true, false]) {
      const { permit_id } = await begin(a);
      if (arrived) service.claimPermit(permit_id, CLAIM);
      expect(service.closePermit(permit_id, CLAIM)).toEqual({
        outcome: "closed",
      });
      // The same call, delivered late.
      expect(service.claimPermit(permit_id, CLAIM)).toMatchObject({
        reason: "no_permit",
      });
      expect(service.status()).toMatchObject({
        open_permits: 0,
        unsettled_claims: 0,
      });
    }
  });

  it("leaves the claim in place if the holder then disappears", async () => {
    const { permit_id } = await begin(a);
    service.claimPermit(permit_id, CLAIM);
    service = restart();
    expect(service.confirmBlockEffective(await decide(a))).toMatchObject({
      reason: "unsettled_claims",
    });
  });

  it("is not stored when the object stops before the write", async () => {
    const { permit_id } = await begin(a);
    storage.before = (step) => {
      throw new Crash(step);
    };
    expect(() => service.claimPermit(permit_id, CLAIM)).toThrow(Crash);
    storage.before = () => {};
    service = restart();
    expect(service.status()).toMatchObject({
      open_permits: 1,
      unsettled_claims: 0,
    });
  });
});

describe("a claim that is tried again", () => {
  it("is granted once, whoever asks", async () => {
    const { permit_id } = await begin(a);
    const outcomes = [CLAIM, CLAIM, OTHER_CLAIM].map(
      (claim_id) => service.claimPermit(permit_id, claim_id).outcome,
    );
    expect(outcomes).toEqual(["granted", "refused", "refused"]);
    expect(service.claimPermit(permit_id, CLAIM)).toMatchObject({
      reason: "already_claimed",
    });
  });

  it("can't be given back by the one that was refused", async () => {
    const { permit_id } = await begin(a);
    service.claimPermit(permit_id, CLAIM);
    service.claimPermit(permit_id, OTHER_CLAIM);
    for (const claim_id of [OTHER_CLAIM, undefined]) {
      expect(service.closePermit(permit_id, claim_id)).toEqual({
        outcome: "refused",
        reason: "claimed",
      });
    }
    expect(service.status()).toMatchObject({ unsettled_claims: 1 });
    service.closePermit(permit_id, CLAIM);
    expect(service.status()).toMatchObject({ unsettled_claims: 0 });
    expect(service.claimPermit(permit_id, OTHER_CLAIM)).toMatchObject({
      reason: "no_permit",
    });
  });

  it("needs an id that is long enough to be random", async () => {
    const { permit_id } = await begin(a);
    expect(() => service.claimPermit(permit_id, "1")).toThrow(/random id/);
  });
});

describe("an intent between the permit and the claim", () => {
  it("refuses the claim", async () => {
    const work = await begin(a);
    const other = await begin(b);
    await intend(a);
    expect(service.claimPermit(work.permit_id, CLAIM)).toEqual({
      outcome: "refused",
      reason: "erasing",
    });
    expect(service.claimPermit(other.permit_id, CLAIM)).toMatchObject({
      outcome: "granted",
    });
  });

  it.each(["the write first", "the intent first"])(
    "lets the database decide about a write: %s",
    async (order) => {
      const work = await begin(a);
      const first = order === "the write first";
      if (first) expect(await write(work)).toBe(true);
      const id = await intend(a);
      // The intent alone doesn't reach the database: nothing is decided yet.
      expect(await service.decide(id)).toEqual({
        outcome: "refused",
        reason: "writes_not_fenced",
      });
      await fence(id, a);
      expect(await write(work, "profile")).toBe(false);
      // Also the same write again, which finds its key there.
      expect(await write(work)).toBe(false);
      const keys = await db.selectFrom("user_keys").selectAll().execute();
      expect(keys).toHaveLength(first ? 1 : 0);
      expect(await service.decide(id)).toMatchObject({ outcome: "journalled" });
    },
  );

  it("refuses a missing subject while a permit names it", async () => {
    const late = await begin(a);
    const id = await intend(a);
    // The wrong tenant was asked, so nothing was raised.
    const raised = await erasure.subjects.raiseGenerations("other", a, 2);
    expect(raised).toBeNull();
    expect(await confirm(id, raised)).toEqual({
      outcome: "refused",
      reason: "subject_missing",
    });
    expect(await service.decide(id)).toMatchObject({
      reason: "writes_not_fenced",
    });
    expect(await write(late)).toBe(true);

    // Also once the permit is given back: its write may still be on its way.
    service.closePermit(late.permit_id);
    expect(await confirm(id, null)).toMatchObject({
      reason: "subject_missing",
    });
  });

  it("refuses generations from before the intent, also without a permit", async () => {
    await erasure.subjects.raiseGenerations(TENANT, a, 1);
    const late = await begin(a, b);
    // Given back while its write is still on its way.
    service.closePermit(late.permit_id);
    const id = await intend(a);
    expect(await confirm(id, await read(a))).toEqual({
      outcome: "refused",
      reason: "generation_too_low",
    });
    expect(await service.decide(id)).toMatchObject({
      reason: "writes_not_fenced",
    });
    await fence(id, a);
    expect(await service.decide(id)).toMatchObject({ outcome: "journalled" });
    expect(await link(late)).toBe(false);
  });

  it("refuses a plain read, until the subject was raised", async () => {
    const late = await begin(a, b);
    service.closePermit(late.permit_id);
    const id = await intend(a);
    expect(await confirm(id, await read(a))).toMatchObject({
      reason: "generation_too_low",
    });
    const floor = service.erasure(id)?.fence_generation ?? 0;
    await erasure.subjects.raiseGenerations(TENANT, a, floor);
    // The answer was lost. Reading shows the same as the raise did.
    expect(await confirm(id, await read(a))).toMatchObject({
      outcome: "confirmed",
    });
    expect(await link(late)).toBe(false);
  });

  it("doesn't depend on the clock", async () => {
    const late = await begin(a, b);
    service.closePermit(late.permit_id);
    // The database's clock is far ahead: its rows look newer than the intent.
    time -= 10 * YEAR;
    const id = await intend(a);
    expect(await confirm(id, await read(a))).toMatchObject({
      reason: "generation_too_low",
    });
    expect(await fence(id, a)).toMatchObject({ outcome: "confirmed" });
    expect(await link(late)).toBe(false);
  });

  it("gets past a permit with a generation that is far too high", async () => {
    const granted = service.openPermit([
      { subject_id: a, auth_generation: 1000 },
    ]);
    expect(granted).toMatchObject({ outcome: "granted" });
    const id = await decide(a);
    expect(service.erasure(id)).toMatchObject({ fence_generation: 1001 });
    expect(await read(a)).toMatchObject({ auth_generation: 1001 });
    expect(service.confirmBlockEffective(id)).toMatchObject({
      outcome: "confirmed",
    });
  });

  it("refuses a generation that is too far above every earlier one", async () => {
    const step = 2 ** 20;
    const ask = (...generations: [number, ...number[]]) => {
      const [first, ...rest] = generations;
      return service.openPermit([
        { subject_id: a, auth_generation: first },
        ...rest.map((auth_generation) => ({ subject_id: b, auth_generation })),
      ]);
    };
    const refused = { outcome: "refused", reason: "generation_too_high" };
    expect(ask(Number.MAX_SAFE_INTEGER)).toEqual(refused);
    expect(ask(1 + step + 1)).toEqual(refused);
    // Another subject of the same permit doesn't move the limit.
    expect(ask(1 + step, 1 + step + 1)).toEqual(refused);
    expect(service.status()).toMatchObject({ open_permits: 0 });
    // Nor did any of it count for the next intent.
    const id = await intend(a);
    expect(service.erasure(id)).toMatchObject({ fence_generation: 2 });
    service.withdraw(id);

    expect(ask(1 + step)).toMatchObject({ outcome: "granted" });
  });

  it("lets a user back in after the highest generation and a withdrawal", async () => {
    // The same mistake a few times. Each time the user can go on.
    for (let i = 0; i < 3; i++) {
      const highest = (await read(a)).auth_generation + 2 ** 20 - 1;
      service.openPermit([{ subject_id: a, auth_generation: highest }]);
      const id = await intend(a);
      expect(await fence(id, a)).toMatchObject({ outcome: "confirmed" });
      expect((await read(a)).auth_generation).toBe(highest + 1);
      service.withdraw(id);
      expect(await write(await begin(a), `purpose_${i}`)).toBe(true);
    }
  });

  it("can still erase a user whose number in the database is far too high", async () => {
    await erasure.subjects.raiseGenerations(TENANT, a, 2 ** 40);
    expect(service.openPermit([await read(a)])).toMatchObject({
      reason: "generation_too_high",
    });
    expect(service.confirmBlockEffective(await decide(a))).toMatchObject({
      outcome: "confirmed",
    });
  });

  it("refuses a plain read when nobody ever asked for a permit", async () => {
    const id = await intend(a);
    expect(service.erasure(id)).toMatchObject({ fence_generation: 2 });
    expect(await confirm(id, await read(a))).toMatchObject({
      reason: "generation_too_low",
    });
  });

  it("can't tell a write with generations that were read again", async () => {
    // Documented as forbidden. This shows why.
    const work = await begin(a);
    await fence(await intend(a), a);
    expect(await write(work)).toBe(false);
    expect(await write({ ...work, subjects: [await read(a)] })).toBe(true);
  });

  it("refuses the generations of another subject, and an unknown operation", async () => {
    const id = await intend(a);
    const other = await erasure.subjects.raiseGenerations(TENANT, b, 2);
    await expect(confirm(id, other)).rejects.toThrow(/another subject/);
    expect(await confirm("op_unknown", null)).toMatchObject({
      reason: "unknown_operation",
    });
  });

  it("starts over for a new intent after one was taken back", async () => {
    const first = await intend(a);
    await fence(first, a);
    expect(service.withdraw(first)).toBe(true);
    const work = await begin(a);
    const second = await intend(a);
    expect(await service.decide(second)).toMatchObject({
      reason: "writes_not_fenced",
    });
    expect(await write(work)).toBe(true);
    await fence(second, a);
    expect(await write(work, "profile")).toBe(false);
  });
});

describe("an intent between the claim and the hand-over", () => {
  it("waits for the holder, who may finish", async () => {
    const work = await begin(a);
    service.claimPermit(work.permit_id, CLAIM);
    const id = await decide(a);
    expect(service.confirmBlockEffective(id)).toMatchObject({
      reason: "unsettled_claims",
    });
    // Its late write changes nothing all the same.
    expect(await write(work)).toBe(false);
    service.closePermit(work.permit_id, CLAIM);
    expect(service.claims()).toEqual([]);
    expect(service.confirmBlockEffective(id)).toMatchObject({
      outcome: "confirmed",
      status: { claims_settled_by_decision: 0 },
    });
  });
});

describe("work on several subjects", () => {
  it("gets one permit for all of them, or none", async () => {
    await intend(b);
    expect(service.openPermit([await read(a), await read(b)])).toMatchObject({
      reason: "erasing",
    });
    expect(service.status()).toMatchObject({ open_permits: 0 });
  });

  it("is refused the claim by an intent for any of them", async () => {
    // Both in one test, since the order of the random ids is not known.
    for (const subject_id of [a, b]) {
      const { permit_id } = await begin(a, b);
      const id = await intend(subject_id);
      expect(service.claimPermit(permit_id, CLAIM)).toMatchObject({
        reason: "erasing",
      });
      service.withdraw(id);
    }
  });

  it.each([0, 1])(
    "holds back the block of each once it is claimed (%i)",
    async (index) => {
      const { permit_id } = await begin(a, b);
      service.claimPermit(permit_id, CLAIM);
      expect(service.status()).toMatchObject({ unsettled_claims: 1 });
      const id = await decide([a, b][index] ?? "");
      expect(service.confirmBlockEffective(id)).toMatchObject({
        reason: "unsettled_claims",
      });
      service.settleClaim(permit_id, DECISION);
      expect(service.confirmBlockEffective(id)).toMatchObject({
        outcome: "confirmed",
      });
    },
  );

  it.each([0, 1])(
    "links nothing once any of them is fenced off (%i)",
    async (index) => {
      const before = await begin(a, b);
      expect(await link(before)).toBe(true);
      const late = await begin(a, b);
      const subject = [a, b][index] ?? "";
      await fence(await intend(subject), subject);
      const revisions = [await read(a), await read(b)];
      expect(await link(late)).toBe(false);
      expect([await read(a), await read(b)]).toEqual(revisions);
    },
  );

  it("links nothing when any one of the generations is an old one", async () => {
    const work = await begin(a, b);
    await erasure.subjects.raiseGenerations(TENANT, a, 2);
    const [now, other] = [await read(a), await read(b)];
    const current = { ...work, subjects: [now, other] };
    for (const old of [{ auth_generation: 1 }, { link_revision: 0 }]) {
      const subjects = [{ ...now, ...old }, other];
      expect(await link({ ...work, subjects })).toBe(false);
    }
    service.close();
    await installAndOpen();
    expect(await link(current)).toBe(false);
    expect(await link({ ...current, traffic_generation: 2 })).toBe(true);
  });
});

describe("closing and opening the tenant", () => {
  it("does not wait for permits that were not claimed", async () => {
    const lost = await begin(a);
    service.close();
    expect(service.status()).toMatchObject({ open_permits: 0 });
    expect(service.claimPermit(lost.permit_id, CLAIM)).toMatchObject({
      reason: "no_permit",
    });
    expect(await installAndOpen()).toEqual({
      outcome: "open",
      traffic_generation: 2,
    });
    expect(service.claimPermit(lost.permit_id, CLAIM)).toMatchObject({
      reason: "no_permit",
    });
    expect(await write(lost)).toBe(false);
  });

  it("waits for a claim from before the close", async () => {
    const lost = await begin(a);
    service.claimPermit(lost.permit_id, CLAIM);
    service.close();
    time += YEAR;
    service = restart();
    expect(await installAndOpen()).toMatchObject({
      reason: "unsettled_claims",
    });
    service.settleClaim(lost.permit_id, DECISION);
    expect(await installAndOpen()).toMatchObject({ outcome: "open" });
  });

  it("stays closed until the database has the new generation", async () => {
    const late = await begin(a);
    service.close();
    for (const installed_generation of [1, 3]) {
      expect(await service.open({ installed_generation })).toEqual({
        outcome: "refused",
        reason: "generation_not_installed",
      });
    }
    // Why it matters: until then the write still passes.
    expect(await write(late)).toBe(true);
    await installAndOpen();
    expect(await write(late, "profile")).toBe(false);
  });
});

describe("a restore to a database with lower generations", () => {
  it("fences earlier writes off by the traffic generation", async () => {
    const backup = sqlite.serialize();
    const late = await begin(a);
    await fence(await intend(a), a);
    expect(await write(late)).toBe(false);

    service.close();
    connect(backup);
    // The generation that the late write compares is back.
    expect(await read(a)).toMatchObject({ auth_generation: 1 });
    expect(await installAndOpen()).toMatchObject({ outcome: "open" });
    expect(await write(late)).toBe(false);
  });

  it("asks for the fence again before a decision", async () => {
    const backup = sqlite.serialize();
    const id = await intend(a);
    await fence(id, a);
    service.close();
    connect(backup);
    expect(service.erasure(id)).toMatchObject({ writes_fenced: false });
    expect(await fence(id, a)).toMatchObject({ reason: "closed" });
    await installAndOpen();
    expect(await service.decide(id)).toMatchObject({
      reason: "writes_not_fenced",
    });
    await fence(id, a);
    expect(await service.decide(id)).toMatchObject({ outcome: "journalled" });
  });

  it("refuses an answer from before the restore, also for a new intent", async () => {
    const backup = sqlite.serialize();
    const first = await intend(a);
    await fence(first, a);
    const answer = {
      installed_generation: await installed(),
      subject: await erasure.subjects.raiseGenerations(TENANT, a, 2),
    };
    expect(answer.subject).toMatchObject({ auth_generation: 3 });
    service.withdraw(first);
    service.close();
    connect(backup);
    await installAndOpen();

    const late = await begin(a, b);
    const second = await intend(a);
    expect(service.confirmWritesFenced(second, answer)).toEqual({
      outcome: "refused",
      reason: "answer_outdated",
    });
    expect(await service.decide(second)).toMatchObject({
      reason: "writes_not_fenced",
    });
    expect(await fence(second, a)).toMatchObject({ outcome: "confirmed" });
    expect(await link(late)).toBe(false);
  });

  it("asks for it again before the block is confirmed", async () => {
    const backup = sqlite.serialize();
    const id = await decide(a);
    service.close();
    connect(backup);
    await installAndOpen();
    expect(service.confirmBlockEffective(id)).toEqual({
      outcome: "refused",
      reason: "writes_not_fenced",
    });
    await fence(id, a);
    expect(service.confirmBlockEffective(id)).toMatchObject({
      outcome: "confirmed",
    });
  });

  it("asks for it again before the live data is confirmed", async () => {
    const backup = sqlite.serialize();
    const id = await decide(a);
    service.confirmBlockEffective(id);
    service.close();
    connect(backup);
    // The time of the block stays, but it is about the database before this one.
    expect(service.erasure(id)).toMatchObject({
      block_effective_at: "2026-01-01T00:00:00.000Z",
      writes_fenced: false,
    });
    const refused = { outcome: "refused", reason: "writes_not_fenced" };
    expect(service.confirmLiveErased(id)).toEqual(refused);
    await installAndOpen();
    expect(service.confirmLiveErased(id)).toEqual(refused);
    await fence(id, a);
    expect(service.confirmLiveErased(id)).toMatchObject({
      outcome: "confirmed",
      status: { writes_fenced: true },
    });
  });

  it("accepts a subject that the restored database doesn't have", async () => {
    const backup = sqlite.serialize();
    const late = (await erasure.subjects.register(TENANT, "auth2|new"))
      .subject_id;
    const work = await begin(late);
    const before = await intend(late);
    service.close();
    const closed = await intend("sub_closed");
    connect(backup);
    await installAndOpen();
    const open = await intend("sub_open");
    for (const id of [before, closed]) {
      expect(await confirm(id, null)).toMatchObject({
        outcome: "confirmed",
      });
    }
    expect(await write(work)).toBe(false);
    // Here a permit was possible in this generation. A close is the way out.
    expect(await confirm(open, null)).toMatchObject({
      reason: "subject_missing",
    });
    service.close();
    await installAndOpen();
    expect(await confirm(open, null)).toMatchObject({
      outcome: "confirmed",
    });
  });

  it("can catch up with a database that has a higher generation", async () => {
    await erasure.tenantGenerations.install(TENANT, 4);
    service.close();
    expect(await installAndOpen()).toMatchObject({
      reason: "generation_not_installed",
    });
    service.close();
    service.close();
    expect(await installAndOpen()).toEqual({
      outcome: "open",
      traffic_generation: 4,
    });
  });

  it("does not forget a claim", async () => {
    const backup = sqlite.serialize();
    service.claimPermit((await begin(a)).permit_id, CLAIM);
    service.close();
    connect(backup);
    expect(await installAndOpen()).toMatchObject({
      reason: "unsettled_claims",
    });
  });
});

describe("settling", () => {
  it("keeps the first decision when it is made twice", async () => {
    const { permit_id } = await begin(a);
    service.claimPermit(permit_id, CLAIM);
    const first = service.settleClaim(permit_id, DECISION);
    time += 60_000;
    const second = service.settleClaim(permit_id, {
      settled_by: `operator_${"2".repeat(32)}`,
      reason: "effect_completed",
    });
    expect(second).toEqual({ ...first, outcome: "already_settled" });
    expect(service.claims()).toMatchObject([
      { settled: { settled_by: OPERATOR, reason: "invocation_ended" } },
    ]);
  });

  it("refuses what is not claimed", async () => {
    const open = await begin(a);
    const closed = await begin(a);
    service.claimPermit(closed.permit_id, CLAIM);
    service.closePermit(closed.permit_id, CLAIM);
    for (const permit_id of [
      open.permit_id,
      closed.permit_id,
      "permit_unknown",
    ]) {
      expect(service.settleClaim(permit_id, DECISION)).toEqual({
        outcome: "refused",
        reason: "no_claim",
      });
    }
    // And the permit that was not claimed can still be used.
    expect(service.claimPermit(open.permit_id, CLAIM)).toMatchObject({
      outcome: "granted",
    });
  });

  it("settles that claim only", async () => {
    const one = await begin(a);
    const two = await begin(a);
    service.claimPermit(one.permit_id, CLAIM);
    service.claimPermit(two.permit_id, OTHER_CLAIM);
    service.settleClaim(one.permit_id, DECISION);
    expect(service.confirmBlockEffective(await decide(a))).toMatchObject({
      reason: "unsettled_claims",
    });
  });

  it("shows afterwards that a decision was wrong", async () => {
    const work = await begin(a);
    service.claimPermit(work.permit_id, CLAIM);
    service.settleClaim(work.permit_id, DECISION);
    const id = await decide(a);
    service.confirmBlockEffective(id);

    // The holder was alive. Its writes change nothing and it gets no new claim,
    // but what it hands over can't be stopped.
    expect(await write(work)).toBe(false);
    expect(service.claimPermit(work.permit_id, CLAIM)).toMatchObject({
      reason: "already_claimed",
    });
    time += 60_000;
    service.closePermit(work.permit_id, CLAIM);
    time += 60_000;
    service.closePermit(work.permit_id, CLAIM);
    expect(service.claims(a)).toMatchObject([
      {
        settled: {
          settled_by: OPERATOR,
          settled_at: "2026-01-01T00:00:00.000Z",
          holder_returned_at: "2026-01-01T00:01:00.000Z",
        },
      },
    ]);
  });
});

describe("an object with permits from before claims existed", () => {
  // The tables as version 1 created them.
  const VERSION_1 = [
    `CREATE TABLE tenant (id INTEGER PRIMARY KEY CHECK (id = 1),
      tenant_id TEXT NOT NULL, open INTEGER NOT NULL,
      traffic_generation INTEGER NOT NULL, anchor_seq INTEGER NOT NULL,
      anchor_digest TEXT, verified_seq INTEGER NOT NULL, verified_digest TEXT)`,
    `CREATE TABLE operations (operation_id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL UNIQUE, intended_at TEXT NOT NULL,
      journal_seq INTEGER UNIQUE, decided_at TEXT, block_effective_at TEXT,
      live_erased_at TEXT)`,
    `CREATE TABLE reservation (id INTEGER PRIMARY KEY CHECK (id = 1),
      operation_id TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL,
      attempts INTEGER NOT NULL, mismatch INTEGER NOT NULL)`,
    `CREATE TABLE permits (permit_id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL, traffic_generation INTEGER NOT NULL,
      changes_links INTEGER NOT NULL)`,
    `CREATE INDEX permits_subject_idx ON permits (subject_id)`,
  ];

  beforeEach(() => {
    storage = new FakeStorage();
    for (const statement of VERSION_1) storage.sql.exec(statement);
    storage.sql.exec(
      `INSERT INTO tenant VALUES (1, ?, 1, 1, 0, NULL, 0, NULL)`,
      TENANT,
    );
    storage.sql.exec(`INSERT INTO permits VALUES ('permit_old', ?, 1, 0)`, a);
    storage.sql.exec(
      `INSERT INTO operations (operation_id, subject_id, intended_at)
       VALUES ('op_old', ?, '2026-01-01T00:00:00.000Z')`,
      a,
    );
  });

  it("counts them as claimed, and keeps everything else", async () => {
    service = restart();
    expect(service.status()).toMatchObject({
      open: true,
      open_permits: 0,
      unsettled_claims: 1,
    });
    expect(service.claims(a)).toEqual([
      {
        permit_id: "permit_old",
        subject_ids: [a],
        claimed_at: null,
        settled: null,
      },
    ]);
    expect(service.erasure("op_old")).toMatchObject({ writes_fenced: false });
    expect(service.claimPermit("permit_old", CLAIM)).toMatchObject({
      reason: "already_claimed",
    });
    expect(await fence("op_old", a)).toEqual({
      outcome: "refused",
      reason: "earlier_permit",
    });
    // Another subject is not affected.
    expect(service.confirmBlockEffective(await decide(b))).toMatchObject({
      outcome: "confirmed",
    });
  });

  it("treats an old intent as made in the current generation", async () => {
    service = restart();
    service.closePermit("permit_old");
    expect(service.erasure("op_old")).toMatchObject({ fence_generation: 2 });
    expect(await confirm("op_old", null)).toMatchObject({
      reason: "subject_missing",
    });
  });

  it("starts a new intent above the first generation", async () => {
    service = restart();
    const id = await intend(b);
    expect(service.erasure(id)).toMatchObject({ fence_generation: 2 });
    expect(await confirm(id, await read(b))).toMatchObject({
      reason: "generation_too_low",
    });
  });

  it.each([
    ["its holder", () => service.closePermit("permit_old")],
    ["a person", () => service.settleClaim("permit_old", DECISION)],
  ])("lets %s settle one", async (_who, settle) => {
    service = restart();
    expect(settle()).toMatchObject({
      outcome: expect.not.stringMatching("refused"),
    });
    const id = await decide(a);
    expect(id).toBe("op_old");
    expect(service.confirmBlockEffective(id)).toMatchObject({
      outcome: "confirmed",
    });
  });

  it("is upgraded once, also when it is interrupted at any step", () => {
    for (let n = 0; ; n++) {
      let count = 0;
      let crashed = false;
      storage.before = (step) => {
        if (count++ !== n) return;
        crashed = true;
        throw new Crash(step);
      };
      try {
        restart();
      } catch (error) {
        if (!(error instanceof Crash)) throw error;
      }
      storage.before = () => {};
      if (!crashed) {
        expect(n).toBeGreaterThan(5);
        break;
      }
      expect(storage.db.prepare(`SELECT permit_id FROM permits`).all()).toEqual(
        [{ permit_id: "permit_old" }],
      );
    }
    service = restart();
    service = restart();
    expect(service.status()).toMatchObject({ unsettled_claims: 1 });
  });

  it("refuses work to code from before the upgrade", () => {
    restart();
    // What that code runs to grant a permit. So it can't overlook a claim.
    expect(() =>
      storage.sql.exec(`INSERT INTO permits VALUES ('permit_x', ?, 1, 0)`, b),
    ).toThrow(/3 columns/);
  });
});
