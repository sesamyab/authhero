import { describe, expect, it } from "vitest";
import {
  digestOf,
  journalKey,
  parseEntry,
  serializeEntry,
  verifyJournal,
  writeEntry,
  type JournalPosition,
} from "../../src/erasure/journal";
import { FakeBucket } from "./fakes";

const TENANT = "tenant-a";

function entry(seq: number, previous_digest: string | null, tenant = TENANT) {
  return serializeEntry({
    version: 1,
    tenant_id: tenant,
    previous_digest,
    decision: {
      kind: "user",
      entity_id: `sub_${seq}`,
      operation_id: `op_${seq}`,
      journal_seq: seq,
      decided_at: "2026-01-01T00:00:00.000Z",
    },
  });
}

async function journalOf(count: number) {
  const bucket = new FakeBucket();
  const positions: JournalPosition[] = [{ seq: 0, digest: null }];
  for (let seq = 1; seq <= count; seq++) {
    const body = entry(seq, positions[seq - 1]!.digest);
    await writeEntry(bucket, TENANT, seq, body);
    positions.push({ seq, digest: await digestOf(body) });
  }
  return { bucket, positions, end: positions[count]! };
}

describe("erasure journal entries", () => {
  it("reads back exactly what it writes", () => {
    const body = entry(1, null);
    expect(serializeEntry(parseEntry(body)!)).toBe(body);
  });

  it.each([
    ["another spelling", (body: string) => `${body} `],
    ["an extra field", (body: string) => body.replace("{", '{"x":1,')],
    ["no JSON", () => "{"],
    ["an unknown version", (body: string) => body.replace(":1,", ":2,")],
  ])("refuses %s", (_, change) => {
    expect(parseEntry(change(entry(1, null)))).toBeNull();
  });

  it("holds no field outside the decision and the chain", () => {
    expect(JSON.parse(entry(1, null))).toEqual({
      version: 1,
      tenant_id: TENANT,
      previous_digest: null,
      decision: {
        kind: "user",
        entity_id: "sub_1",
        operation_id: "op_1",
        journal_seq: 1,
        decided_at: "2026-01-01T00:00:00.000Z",
      },
    });
  });

  it("keeps the keys of tenants with similar ids apart and in order", () => {
    expect(journalKey("a/b", 1)).toBe("erasures/v1/a%2Fb/000000000001");
    expect(journalKey("a", 9) < journalKey("a", 10)).toBe(true);
    expect(() => journalKey("a", 0)).toThrow();
    expect(() => journalKey("a", 1e12)).toThrow();
  });
});

describe("writing to the erasure journal", () => {
  it("never replaces an entry", async () => {
    const { bucket } = await journalOf(1);
    const before = bucket.text(journalKey(TENANT, 1));
    expect(await writeEntry(bucket, TENANT, 1, entry(1, "0".repeat(64)))).toBe(
      "mismatch",
    );
    expect(bucket.text(journalKey(TENANT, 1))).toBe(before);
  });

  it("confirms an entry that an earlier attempt wrote", async () => {
    const { bucket } = await journalOf(1);
    expect(await writeEntry(bucket, TENANT, 1, entry(1, null))).toBe(
      "confirmed",
    );
  });

  it("does not trust a write that can't be read back", async () => {
    const bucket = new FakeBucket();
    bucket.nextPut = ["ignore"];
    expect(await writeEntry(bucket, TENANT, 1, entry(1, null))).toBe(
      "unconfirmed",
    );
  });

  it("settles a write that R2 answers with an error by reading", async () => {
    const bucket = new FakeBucket();
    bucket.nextPut = ["lost"];
    expect(await writeEntry(bucket, TENANT, 1, entry(1, null))).toBe(
      "confirmed",
    );
    bucket.nextPut = ["fail"];
    expect(await writeEntry(bucket, TENANT, 2, entry(2, null))).toBe(
      "unconfirmed",
    );
  });

  it("recognizes a taken position under a bucket lock", async () => {
    const { bucket } = await journalOf(1);
    bucket.locked = true;
    expect(await writeEntry(bucket, TENANT, 1, entry(1, null))).toBe(
      "confirmed",
    );
    expect(await writeEntry(bucket, TENANT, 1, entry(1, "0".repeat(64)))).toBe(
      "mismatch",
    );
  });

  it("keeps the entry that was first when a late write lands", async () => {
    const bucket = new FakeBucket();
    bucket.nextPut = ["late"];
    await writeEntry(bucket, TENANT, 1, entry(1, null));
    bucket.set(journalKey(TENANT, 1), "{}");
    bucket.land();
    expect(bucket.text(journalKey(TENANT, 1))).toBe("{}");
  });

  it("compares bytes, not text", async () => {
    // The replacement character is what a damaged byte is decoded as.
    const tenant = "tenant-\uFFFD";
    const body = entry(1, null, tenant);
    const bucket = new FakeBucket();
    const key = journalKey(tenant, 1);
    const anchor = { seq: 1, digest: await digestOf(body) };
    expect(await writeEntry(bucket, tenant, 1, body)).toBe("confirmed");
    expect(await verifyJournal(bucket, tenant, anchor)).toMatchObject({
      outcome: "verified",
    });

    const bytes = [...bucket.objects.get(key)!];
    bytes.splice(bytes.indexOf(0xef), 3, 0xff);
    bucket.objects.set(key, new Uint8Array(bytes));
    expect(bucket.text(key)).toBe(body);
    expect(await writeEntry(bucket, tenant, 1, body)).toBe("mismatch");
    expect(await verifyJournal(bucket, tenant, anchor)).toMatchObject({
      problem: "broken_chain",
    });
  });

  it("sees a byte order mark as another entry", async () => {
    const bucket = new FakeBucket();
    bucket.set(journalKey(TENANT, 1), `\uFEFF${entry(1, null)}`);
    expect(await writeEntry(bucket, TENANT, 1, entry(1, null))).toBe(
      "mismatch",
    );
  });
});

describe("verifying the erasure journal", () => {
  it("accepts an empty and a complete journal", async () => {
    const empty = await journalOf(0);
    expect(await verifyJournal(empty.bucket, TENANT, empty.end)).toEqual({
      outcome: "verified",
      decisions: [],
    });
    const { bucket, end } = await journalOf(3);
    expect(await verifyJournal(bucket, TENANT, end)).toMatchObject({
      outcome: "verified",
      decisions: [{ journal_seq: 1 }, { journal_seq: 2 }, { journal_seq: 3 }],
    });
  });

  it("continues from where it stopped", async () => {
    const { bucket, end, positions } = await journalOf(3);
    const first = await verifyJournal(bucket, TENANT, end, { limit: 2 });
    expect(first).toMatchObject({ outcome: "partial", position: positions[2] });
    expect(
      await verifyJournal(bucket, TENANT, end, {
        from: positions[2],
        limit: 2,
      }),
    ).toMatchObject({ outcome: "verified", decisions: [{ journal_seq: 3 }] });
  });

  it.each([0, -1, 1.5, NaN, Infinity])(
    "refuses a limit of %s",
    async (limit) => {
      const { bucket, end } = await journalOf(1);
      await expect(
        verifyJournal(bucket, TENANT, end, { limit }),
      ).rejects.toThrow(/positive integer/);
    },
  );

  it.each([1, 2, 3])("notices that entry %i of 3 is missing", async (seq) => {
    const { bucket, end } = await journalOf(3);
    bucket.objects.delete(journalKey(TENANT, seq));
    expect(await verifyJournal(bucket, TENANT, end)).toEqual({
      outcome: "invalid",
      problem: "gap",
      seq,
    });
  });

  it("notices an entry after the anchor", async () => {
    const { bucket, positions } = await journalOf(3);
    expect(await verifyJournal(bucket, TENANT, positions[2]!)).toEqual({
      outcome: "invalid",
      problem: "unexpected_entry",
      seq: 3,
    });
    expect(await verifyJournal(bucket, TENANT, positions[0]!)).toMatchObject({
      problem: "unexpected_entry",
    });
  });

  it("notices a changed entry, also when it is the last", async () => {
    for (const seq of [1, 2, 3]) {
      const { bucket, end } = await journalOf(3);
      const key = journalKey(TENANT, seq);
      bucket.set(key, bucket.text(key).replace(`op_${seq}`, "op_other"));
      expect(await verifyJournal(bucket, TENANT, end)).toMatchObject({
        outcome: "invalid",
        problem: "broken_chain",
      });
    }
  });

  it("refuses an entry of another tenant or position", async () => {
    for (const body of [entry(1, null, "tenant-b"), entry(2, null)]) {
      const bucket = new FakeBucket();
      bucket.set(journalKey(TENANT, 1), body);
      const anchor = { seq: 1, digest: await digestOf(body) };
      expect(await verifyJournal(bucket, TENANT, anchor)).toMatchObject({
        problem: "broken_chain",
      });
    }
  });

  it("does not see the entries of another tenant", async () => {
    const { bucket } = await journalOf(2);
    expect(
      await verifyJournal(bucket, "tenant", { seq: 0, digest: null }),
    ).toMatchObject({ outcome: "verified" });
  });
});
