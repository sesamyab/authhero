import { z } from "@hono/zod-openapi";
import { tombstoneSchema, type Tombstone } from "@authhero/adapter-interfaces";
import type { JournalBucket } from "./types";

// The external journal of permanent erasure decisions: one immutable R2 object
// per decision, numbered from 1 without gaps, each holding the digest of the
// one before. It lives outside the tenant's database, so restoring that
// database does not undo a decision.

const SEQUENCE_DIGITS = 12;
const DIGEST = /^[0-9a-f]{64}$/;

const journalEntrySchema = z
  .object({
    version: z.literal(1),
    tenant_id: z.string().min(1),
    /** SHA-256 of the previous entry's bytes. Null for the first. */
    previous_digest: z.string().regex(DIGEST).nullable(),
    decision: tombstoneSchema,
  })
  .strict();
export type JournalEntry = z.infer<typeof journalEntrySchema>;

/** How far the journal is confirmed: its last entry and that entry's digest. */
export interface JournalPosition {
  seq: number;
  /** Null when there is no entry yet. */
  digest: string | null;
}

export const EMPTY_JOURNAL: JournalPosition = { seq: 0, digest: null };

/** Everything of one tenant is under this prefix, and nothing else is. */
function tenantPrefix(tenant_id: string): string {
  return `erasures/v1/${encodeURIComponent(tenant_id)}/`;
}

export function journalKey(tenant_id: string, seq: number): string {
  if (!Number.isSafeInteger(seq) || seq < 1 || seq >= 10 ** SEQUENCE_DIGITS) {
    throw new Error("The journal position is out of range");
  }
  return `${tenantPrefix(tenant_id)}${String(seq).padStart(SEQUENCE_DIGITS, "0")}`;
}

/**
 * The one way to write an entry down. A retry sends the same bytes, and an
 * entry that was read must serialize to what was read, so there is never a
 * second form with another digest.
 */
export function serializeEntry(entry: JournalEntry): string {
  const { decision } = entry;
  return JSON.stringify({
    version: entry.version,
    tenant_id: entry.tenant_id,
    previous_digest: entry.previous_digest,
    decision: {
      kind: decision.kind,
      entity_id: decision.entity_id,
      operation_id: decision.operation_id,
      journal_seq: decision.journal_seq,
      decided_at: decision.decided_at,
    },
  });
}

export function parseEntry(body: string): JournalEntry | null {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  const parsed = journalEntrySchema.safeParse(value);
  return parsed.success && serializeEntry(parsed.data) === body
    ? parsed.data
    : null;
}

function encode(body: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(body));
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", bytes);
}

export async function digestOf(body: string): Promise<string> {
  const hash = new Uint8Array(await sha256(encode(body)));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

async function readBody(
  bucket: JournalBucket,
  key: string,
): Promise<string | null> {
  const object = await bucket.get(key);
  if (!object) return null;
  // Keep a byte order mark, so the text equals what was written only if the
  // bytes do.
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    await object.arrayBuffer(),
  );
}

/**
 * Write an entry unless its position is taken, and read back what is there.
 *
 * - `confirmed`: the journal holds exactly this entry, from this or an earlier
 *   attempt.
 * - `unconfirmed`: nothing can be read there. That proves only that it was
 *   missing at that moment; an earlier write may still land, so the position
 *   stays taken.
 * - `mismatch`: the position holds something else. Never overwrite it.
 *
 * Throws when R2 does, which says nothing about whether the write landed.
 */
export async function writeEntry(
  bucket: JournalBucket,
  tenant_id: string,
  seq: number,
  body: string,
): Promise<"confirmed" | "unconfirmed" | "mismatch"> {
  const key = journalKey(tenant_id, seq);
  const bytes = encode(body);
  await bucket.put(key, bytes, {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    // R2 refuses the write if the bytes were damaged on the way.
    sha256: await sha256(bytes),
    httpMetadata: { contentType: "application/json" },
  });
  // The result of the put does not matter: a refused write and a lost answer
  // are both settled by what is stored.
  const stored = await readBody(bucket, key);
  if (stored === null) return "unconfirmed";
  return stored === body ? "confirmed" : "mismatch";
}

export type JournalProblem =
  /** A position up to the expected one has no entry. */
  | "gap"
  /** An entry is malformed, misplaced or does not continue the chain. */
  | "broken_chain"
  /** There is an entry after the expected position. */
  | "unexpected_entry";

export type VerifyResult =
  | { outcome: "verified"; decisions: Tombstone[] }
  /** Stopped at `limit`. Continue from `position`. */
  | { outcome: "partial"; position: JournalPosition; decisions: Tombstone[] }
  | { outcome: "invalid"; problem: JournalProblem; seq: number };

/**
 * Check the journal from `from` (exclusive) to `expected`, which has to come
 * from outside the journal: a listing alone cannot show that an entry at the
 * end is missing. Reads at most `limit` entries.
 */
export async function verifyJournal(
  bucket: JournalBucket,
  tenant_id: string,
  expected: JournalPosition,
  {
    from = EMPTY_JOURNAL,
    limit = 500,
  }: {
    from?: JournalPosition;
    limit?: number;
  } = {},
): Promise<VerifyResult> {
  const decisions: Tombstone[] = [];
  let position = from;

  while (position.seq < expected.seq) {
    if (decisions.length >= limit) {
      return { outcome: "partial", position, decisions };
    }
    const seq = position.seq + 1;
    const body = await readBody(bucket, journalKey(tenant_id, seq));
    if (body === null) return { outcome: "invalid", problem: "gap", seq };
    const entry = parseEntry(body);
    if (
      !entry ||
      entry.tenant_id !== tenant_id ||
      entry.decision.journal_seq !== seq ||
      entry.previous_digest !== position.digest
    ) {
      return { outcome: "invalid", problem: "broken_chain", seq };
    }
    decisions.push(entry.decision);
    position = { seq, digest: await digestOf(body) };
  }
  if (position.seq !== expected.seq || position.digest !== expected.digest) {
    return { outcome: "invalid", problem: "broken_chain", seq: position.seq };
  }

  const { objects } = await bucket.list({
    prefix: tenantPrefix(tenant_id),
    ...(expected.seq > 0 && {
      startAfter: journalKey(tenant_id, expected.seq),
    }),
    limit: 1,
  });
  return objects.length > 0
    ? { outcome: "invalid", problem: "unexpected_entry", seq: expected.seq + 1 }
    : { outcome: "verified", decisions };
}
