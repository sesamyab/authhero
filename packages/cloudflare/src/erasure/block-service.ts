import { z } from "@hono/zod-openapi";
import { nanoid } from "nanoid";
import {
  tombstoneSchema,
  userSubjectSchema,
  type Tombstone,
} from "@authhero/adapter-interfaces";
import {
  EMPTY_JOURNAL,
  digestOf,
  parseEntry,
  serializeEntry,
  verifyJournal,
  writeEntry,
  type JournalPosition,
  type JournalProblem,
} from "./journal";
import type { BlockStorage, JournalBucket } from "./types";

// Every state change is one transactionSync, so a crash leaves either all of it
// or none. Calls to R2 are never inside one. What has to survive a crash is
// written before the call that depends on it:
//
//   intent -> reservation (with the finished entry) -> R2 -> anchor
//
// A reservation is only ever settled by finding exactly its own entry in the
// journal. Everything else leaves it, and the subject stays blocked.
//
// This is the first version of the schema, and every object starts from it. It
// never changes: what came later is in UPGRADE.
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS tenant (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    tenant_id TEXT NOT NULL,
    open INTEGER NOT NULL,
    traffic_generation INTEGER NOT NULL,
    anchor_seq INTEGER NOT NULL,
    anchor_digest TEXT,
    verified_seq INTEGER NOT NULL,
    verified_digest TEXT
  )`,
  // One row per erasure. The states have a column each and are never derived
  // from one another.
  `CREATE TABLE IF NOT EXISTS operations (
    operation_id TEXT PRIMARY KEY,
    subject_id TEXT NOT NULL UNIQUE,
    intended_at TEXT NOT NULL,
    journal_seq INTEGER UNIQUE,
    decided_at TEXT,
    block_effective_at TEXT,
    live_erased_at TEXT
  )`,
  // At most one entry is on its way to the journal.
  `CREATE TABLE IF NOT EXISTS reservation (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    operation_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    body TEXT NOT NULL,
    attempts INTEGER NOT NULL,
    -- 1 once another entry was read at the position. Never settled after that.
    mismatch INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS permits (
    permit_id TEXT PRIMARY KEY,
    subject_id TEXT NOT NULL,
    traffic_generation INTEGER NOT NULL,
    changes_links INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS permits_subject_idx ON permits (subject_id)`,
  `CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY)`,
];

// Version 2: a permit covers one or more subjects, and is claimed once before
// its work takes effect outside the database.
//
// A permit from version 1 may have passed its last check already, and nothing
// tells which generation its writes compare. So it counts as claimed, by nobody
// known, until it is given back or a person settles it.
//
// Code for version 1 can't store a permit in the new table, so a rollback to it
// refuses work instead of overlooking a claim.
const UPGRADE = [
  `CREATE TABLE claims (
    permit_id TEXT PRIMARY KEY,
    -- Null, like claimed_at, for a permit from version 1.
    claim_id TEXT,
    claimed_at TEXT,
    settled_by TEXT,
    settled_reason TEXT,
    settled_at TEXT,
    holder_returned_at TEXT
  )`,
  `INSERT INTO claims (permit_id) SELECT permit_id FROM permits`,
  `ALTER TABLE permits RENAME TO permits_v1`,
  // One row per permit and subject.
  `CREATE TABLE permits (
    permit_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    traffic_generation INTEGER NOT NULL,
    PRIMARY KEY (permit_id, subject_id)
  )`,
  `INSERT INTO permits
     SELECT permit_id, subject_id, traffic_generation FROM permits_v1`,
  `DROP TABLE permits_v1`,
  `CREATE INDEX permits_subject_idx ON permits (subject_id)`,
  // The highest auth generation that any permit was asked for with. One number
  // for the whole tenant, so nothing is kept per user.
  `ALTER TABLE tenant ADD COLUMN highest_generation INTEGER NOT NULL DEFAULT 1`,
  // The auth generation that the subject has to reach: higher than what any
  // permit from before the intent compares.
  `ALTER TABLE operations
     ADD COLUMN fence_generation INTEGER NOT NULL DEFAULT 2`,
  // The last traffic generation in which the subject could get a permit.
  `ALTER TABLE operations
     ADD COLUMN permitted_until INTEGER NOT NULL DEFAULT 0`,
  `UPDATE operations SET permitted_until =
     coalesce((SELECT traffic_generation FROM tenant), 0)`,
  // The traffic generation under which earlier writes were fenced off.
  `ALTER TABLE operations ADD COLUMN fenced_generation INTEGER`,
  `INSERT INTO schema_version VALUES (2)`,
];

const tenantRow = z.object({
  tenant_id: z.string(),
  open: z.number(),
  traffic_generation: z.number(),
  anchor_seq: z.number(),
  anchor_digest: z.string().nullable(),
  verified_seq: z.number(),
  verified_digest: z.string().nullable(),
  highest_generation: z.number(),
});

const operationRow = z.object({
  operation_id: z.string(),
  subject_id: z.string(),
  intended_at: z.string(),
  journal_seq: z.number().nullable(),
  decided_at: z.string().nullable(),
  block_effective_at: z.string().nullable(),
  live_erased_at: z.string().nullable(),
  fence_generation: z.number(),
  permitted_until: z.number(),
  fenced_generation: z.number().nullable(),
});

const reservationRow = z.object({
  operation_id: z.string(),
  seq: z.number(),
  body: z.string(),
  attempts: z.number(),
  mismatch: z.number(),
});

const claimRow = z.object({
  permit_id: z.string(),
  claim_id: z.string().nullable(),
  claimed_at: z.string().nullable(),
  settled_by: z.string().nullable(),
  settled_reason: z.string().nullable(),
  settled_at: z.string().nullable(),
  holder_returned_at: z.string().nullable(),
});

/** Random per attempt, so it has to be long enough not to be used twice. */
const claimIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{16,64}$/, "Must be a random id");

const permitSubjectSchema = userSubjectSchema.pick({
  subject_id: true,
  auth_generation: true,
});
/** A subject with its auth generation, as read from the tenant's database. */
export type PermitSubject = z.infer<typeof permitSubjectSchema>;

const claimDecisionSchema = z.object({
  /**
   * Who decided: `operator_` and 32 random hexadecimal digits, which the host
   * maps to a person somewhere else. A name doesn't fit in it.
   */
  settled_by: z
    .string()
    .regex(/^operator_[0-9a-f]{32}$/, "Must be an opaque operator id"),
  /**
   * Why the claim can have no further effect. That it is old is no reason.
   *
   * - `invocation_ended`: there is evidence that the invocation is over
   * - `effect_completed`: the result is known to have been handed over already
   * - `effect_prevented`: whatever is still sent is known to be refused
   */
  reason: z.enum(["invocation_ended", "effect_completed", "effect_prevented"]),
});
export type ClaimDecision = z.infer<typeof claimDecisionSchema>;

/**
 * How far one permit may go above the highest auth generation so far. Every
 * erasure after it starts from there, so a single mistake must not bring the
 * numbers near their end. Relative, so that a subject which was raised to the
 * next number can always get a permit again.
 */
const MAX_GENERATION_STEP = 2 ** 20;

const FIRST_RETRY_MS = 30_000;
const MAX_RETRY_MS = 60 * 60_000;

/**
 * The four states of an erasure. They are reported separately because each
 * promises something else, and none follows from an earlier one.
 */
export interface ErasureStatus {
  operation_id: string;
  subject_id: string;
  /** New permits for the subject are refused from here on. */
  intended_at: string;
  /**
   * The auth generation that the subject has to reach in the database. Pass it
   * to `ErasureStorage.subjects.raiseGenerations`. It is higher than what any
   * permit from before the intent compares.
   */
  fence_generation: number;
  /**
   * Writes that were permitted before the intent can no longer change anything
   * in the database. Verify the subject and its links only once this is true.
   * It is false again after the tenant was closed, since the database may have
   * been restored.
   */
  writes_fenced: boolean;
  /** Claims from before the intent that may still have an effect. */
  unsettled_claims: number;
  /**
   * Claims that a person declared settled. If it isn't 0, the block rests on
   * those decisions too. See {@link ErasureBlockService.claims}.
   */
  claims_settled_by_decision: number;
  /** 1. The decision is in the journal, for good. Null: not confirmed yet. */
  decision: Tombstone | null;
  /**
   * 2. Work that was already running can no longer take effect. This is when that
   * was confirmed. It says nothing about a database that was restored since.
   */
  block_effective_at: string | null;
  /** 3. The live data is gone. */
  live_erased_at: string | null;
  /**
   * 4. No recoverable copy is left. Always null for now: it depends on restores
   * and exports, which this service does not know about yet.
   */
  recovery_passed_at: null;
}

export interface BlockServiceStatus {
  tenant_id: string;
  open: boolean;
  traffic_generation: number;
  journal: JournalPosition;
  /** An entry that is reserved but not confirmed in the journal. */
  unsettled: {
    operation_id: string;
    seq: number;
    attempts: number;
    /**
     * The journal holds another entry at the position. This is final: nothing
     * is tried again, and the tenant can't be opened. It needs a person.
     */
    mismatch: boolean;
  } | null;
  /** Permits that are not claimed. They hold nothing back. */
  open_permits: number;
  /** Claims that hold back the opening of the tenant. */
  unsettled_claims: number;
}

/** A permit that was claimed and not given back, or that a person settled. */
export interface PermitClaim {
  permit_id: string;
  subject_ids: string[];
  /** Null for a permit from before claims existed. */
  claimed_at: string | null;
  /** Null while the claim may still have an effect. */
  settled: {
    settled_by: string;
    reason: string;
    settled_at: string;
    /**
     * The holder gave the permit back after all. It was still running after the
     * decision, so the decision was wrong or came too early.
     */
    holder_returned_at: string | null;
  } | null;
}

export type Refused<Reason extends string> = {
  outcome: "refused";
  reason: Reason;
};

export type InitializeResult =
  | { outcome: "initialized"; status: BlockServiceStatus }
  /**
   * The journal has entries but this service knows none: its state was lost, so
   * nothing can show that the journal is complete.
   */
  | Refused<"journal_not_empty">;

export type OpenResult =
  | { outcome: "open"; traffic_generation: number }
  /** Verified up to `seq` so far. Call again to continue. */
  | { outcome: "verifying"; seq: number }
  | Refused<
      | "not_initialized"
      | "unsettled_decision"
      /** Final. See {@link BlockServiceStatus.unsettled}. */
      | "journal_mismatch"
      /** The database doesn't have the current traffic generation. */
      | "generation_not_installed"
      | "unsettled_claims"
      | JournalProblem
      /** Something changed while the journal was read. */
      | "changed"
    >;

export type IntendResult =
  | { outcome: "intended"; status: ErasureStatus }
  | Refused<"not_initialized">;

export type DecideResult =
  | { outcome: "journalled"; status: ErasureStatus }
  /**
   * This operation's entry is reserved, but its outcome in the journal is not
   * known. The subject stays blocked, and the alarm completes the decision.
   */
  | { outcome: "pending" }
  | Refused<
      | "unknown_operation"
      | "closed"
      /** Call `confirmWritesFenced`, and verify the links after it. */
      | "writes_not_fenced"
      /**
       * The entry of another operation is in the way, and its outcome is not
       * known. Nothing is reserved for this one: call `decide` again later.
       */
      | "another_decision_pending"
      /** The journal holds another entry at the reserved position. */
      | "journal_mismatch"
    >;

export type PermitResult =
  | { outcome: "granted"; permit_id: string; traffic_generation: number }
  | Refused<
      | "closed"
      | "erasing"
      /**
       * An auth generation is more than a million above every earlier one. Only a
       * mistake gets there: check what was read.
       */
      | "generation_too_high"
    >;

export type ClaimResult =
  | { outcome: "granted" }
  | Refused<
      /** Given back, never granted, or from before the tenant was closed. */
      | "no_permit"
      /** Also for a retry with the same claim id: a claim is granted once. */
      | "already_claimed"
      | "erasing"
    >;

export type ClosePermitResult =
  | { outcome: "closed" }
  /** The permit is claimed under another claim id, and stays. */
  | Refused<"claimed">;

export type SettleClaimResult =
  | { outcome: "settled"; claim: PermitClaim }
  /** The first decision stays as it was. */
  | { outcome: "already_settled"; claim: PermitClaim }
  /** There is no such permit, or it isn't claimed and holds nothing back. */
  | Refused<"no_claim">;

export type FenceResult =
  | { outcome: "confirmed"; status: ErasureStatus }
  | Refused<
      | "unknown_operation"
      | "closed"
      /**
       * A permit from before claims existed is out. Nothing tells what its
       * writes compare.
       */
      | "earlier_permit"
      /**
       * The answer is from before the tenant was last closed. The database may
       * have been restored since, so ask it again.
       */
      | "answer_outdated"
      /** Lower than `fence_generation`: raise it to that. */
      | "generation_too_low"
      /**
       * The subject isn't in the database, although it could get a permit since
       * the tenant was last closed. Most likely the wrong tenant or database was
       * asked. If not, close and open the tenant, or withdraw the intent.
       */
      | "subject_missing"
    >;

export type ConfirmResult =
  | { outcome: "confirmed"; status: ErasureStatus }
  | Refused<
      | "unknown_operation"
      | "too_early"
      | "writes_not_fenced"
      | "unsettled_claims"
    >;

export interface ErasureBlockServiceOptions {
  storage: BlockStorage;
  bucket: JournalBucket;
  tenant_id: string;
  now?: () => Date;
}

/**
 * Holds what has to outlive a restore of one tenant's database: whether the
 * tenant is open, its traffic generation, and which erasures are intended and
 * decided. Run it in a Durable Object per tenant, as in this example:
 * https://github.com/sesamyab/authhero/blob/main/packages/cloudflare/src/erasure/durable-object.example.ts
 *
 * It starts closed. While anything about the journal is uncertain, the affected
 * subject or the whole tenant stays closed; nothing here times out into open.
 */
export class ErasureBlockService {
  private readonly storage: BlockStorage;
  private readonly bucket: JournalBucket;
  private readonly tenant_id: string;
  private readonly now: () => Date;
  /** The write that is under way, shared by concurrent callers. */
  private settling: Promise<"settled" | "pending" | "mismatch"> | null = null;

  constructor(options: ErasureBlockServiceOptions) {
    this.storage = options.storage;
    this.bucket = options.bucket;
    this.tenant_id = options.tenant_id;
    this.now = options.now ?? (() => new Date());
    this.storage.transactionSync(() => {
      for (const statement of SCHEMA) this.storage.sql.exec(statement);
      const upgraded = this.storage.sql
        .exec(`SELECT version FROM schema_version`)
        .toArray();
      if (upgraded.length > 0) return;
      for (const statement of UPGRADE) this.storage.sql.exec(statement);
    });
    const tenant = this.tenant();
    if (tenant && tenant.tenant_id !== this.tenant_id) {
      throw new Error("The erasure block service belongs to another tenant");
    }
  }

  /**
   * Take the service into use for a new tenant, which has no journal yet.
   * Idempotent. The tenant stays closed until {@link open}.
   */
  async initialize(): Promise<InitializeResult> {
    if (!this.tenant()) {
      const journal = await verifyJournal(
        this.bucket,
        this.tenant_id,
        EMPTY_JOURNAL,
      );
      if (journal.outcome !== "verified") {
        return { outcome: "refused", reason: "journal_not_empty" };
      }
      this.storage.sql.exec(
        `INSERT INTO tenant (id, tenant_id, open, traffic_generation,
           anchor_seq, verified_seq)
         VALUES (1, ?, 0, 1, 0, 0) ON CONFLICT (id) DO NOTHING`,
        this.tenant_id,
      );
    }
    const status = this.status();
    if (!status) throw new Error("The erasure block service was not stored");
    return { outcome: "initialized", status };
  }

  /** Null until {@link initialize}. */
  status(): BlockServiceStatus | null {
    const tenant = this.tenant();
    if (!tenant) return null;
    const reservation = this.reservation();
    return {
      tenant_id: tenant.tenant_id,
      open: tenant.open === 1,
      traffic_generation: tenant.traffic_generation,
      journal: { seq: tenant.anchor_seq, digest: tenant.anchor_digest },
      unsettled: reservation && {
        operation_id: reservation.operation_id,
        seq: reservation.seq,
        attempts: reservation.attempts,
        mismatch: reservation.mismatch === 1,
      },
      open_permits: this.countOpenPermits(),
      unsettled_claims: this.countClaims("unsettled"),
    };
  }

  /**
   * Refuse new permits, claims and decisions, and raise the traffic generation.
   * Permits that are not claimed are void from here on. Also stops an
   * {@link open} that is under way. An entry that is already reserved is still
   * settled.
   *
   * Close before the tenant's database is restored, never after.
   */
  close(): BlockServiceStatus | null {
    this.storage.transactionSync(() => this.closeTenant());
    return this.status();
  }

  /**
   * Open the tenant once its whole journal has been read back and matches the
   * anchor. A long journal takes several calls, `limit` entries each.
   *
   * `installed_generation` is the traffic generation that the tenant's database
   * has, read from the primary after the last restore. It has to be the current
   * one. That is what makes writes from before the close harmless, also in a
   * database that was restored to lower generations.
   */
  async open({
    installed_generation,
    limit = 500,
  }: {
    installed_generation: number;
    limit?: number;
  }): Promise<OpenResult> {
    const before = this.tenant();
    if (!before) return { outcome: "refused", reason: "not_initialized" };
    if (before.open) {
      return {
        outcome: "open",
        traffic_generation: before.traffic_generation,
      };
    }
    const hindrance = this.openHindrance();
    if (hindrance) return { outcome: "refused", reason: hindrance };
    if (installed_generation !== before.traffic_generation) {
      return { outcome: "refused", reason: "generation_not_installed" };
    }

    const result = await verifyJournal(
      this.bucket,
      this.tenant_id,
      { seq: before.anchor_seq, digest: before.anchor_digest },
      {
        from: { seq: before.verified_seq, digest: before.verified_digest },
        limit,
      },
    );

    return this.storage.transactionSync((): OpenResult => {
      // Reading took time. Whatever it showed counts only if nothing moved. No
      // claim or reservation can have been added to a closed tenant.
      const tenant = this.tenant();
      if (
        !tenant ||
        tenant.open !== before.open ||
        tenant.traffic_generation !== before.traffic_generation ||
        tenant.anchor_seq !== before.anchor_seq ||
        tenant.anchor_digest !== before.anchor_digest ||
        tenant.verified_seq !== before.verified_seq
      ) {
        return { outcome: "refused", reason: "changed" };
      }
      if (result.outcome === "invalid") {
        this.setVerified(EMPTY_JOURNAL);
        return { outcome: "refused", reason: result.problem };
      }
      if (result.outcome === "partial") {
        this.setVerified(result.position);
        return { outcome: "verifying", seq: result.position.seq };
      }
      this.setVerified(EMPTY_JOURNAL);
      this.storage.sql.exec(`UPDATE tenant SET open = 1`);
      return { outcome: "open", traffic_generation: tenant.traffic_generation };
    });
  }

  /**
   * Ask to carry out work for one or more subjects: all of them, or none.
   * Refused while the tenant is closed and from the moment an erasure of any of
   * them is intended. Work that links or unlinks identities needs one permit for
   * every subject involved.
   *
   * Read the subjects from the database before this call, and compare exactly
   * those generations and the returned traffic generation in the SQL of every
   * write. Never read them again for a write under the same permit: nothing can
   * check that, and the write could pass although an erasure has begun.
   *
   * Nothing waits for a permit that is not claimed, so it does no harm if its
   * holder disappears.
   */
  openPermit(subjects: [PermitSubject, ...PermitSubject[]]): PermitResult {
    const covered = subjects.map((subject) =>
      permitSubjectSchema.parse(subject),
    );
    return this.storage.transactionSync((): PermitResult => {
      const tenant = this.tenant();
      if (!tenant?.open) return { outcome: "refused", reason: "closed" };
      if (covered.some(({ subject_id }) => this.operationOf(subject_id))) {
        return { outcome: "refused", reason: "erasing" };
      }
      const limit = tenant.highest_generation + MAX_GENERATION_STEP;
      if (covered.some(({ auth_generation }) => auth_generation > limit)) {
        return { outcome: "refused", reason: "generation_too_high" };
      }
      const permit_id = `permit_${nanoid()}`;
      for (const { subject_id, auth_generation } of covered) {
        this.storage.sql.exec(
          `INSERT INTO permits VALUES (?, ?, ?)`,
          permit_id,
          subject_id,
          tenant.traffic_generation,
        );
        // Kept after the permit is given back: its last write may still come.
        this.storage.sql.exec(
          `UPDATE tenant SET highest_generation = max(highest_generation, ?)`,
          auth_generation,
        );
      }
      return {
        outcome: "granted",
        permit_id,
        traffic_generation: tenant.traffic_generation,
      };
    });
  }

  /**
   * Claim a permit, once, right before its result is handed over or has an
   * effect outside the database. Only `granted` allows that, and only to the
   * invocation that called: never pass it on to a queue or a detached job.
   *
   * `claim_id` is a new random id for every call. Keep it, since only it can give
   * the permit back. If the answer is lost, don't hand anything over and call
   * {@link closePermit} with it: the claim may have been stored, and it is never
   * granted again.
   *
   * From here the permit holds back an erasure and the opening of the tenant
   * until it is given back or settled, however long that takes.
   */
  claimPermit(permit_id: string, claim_id: string): ClaimResult {
    claimIdSchema.parse(claim_id);
    return this.storage.transactionSync((): ClaimResult => {
      if (this.claim(permit_id)) {
        return { outcome: "refused", reason: "already_claimed" };
      }
      // A close removes the permits that were not claimed, so one that is left
      // is from the current generation, and the tenant is open.
      const subjects = this.subjectsOf(permit_id);
      if (subjects.length === 0) {
        return { outcome: "refused", reason: "no_permit" };
      }
      if (subjects.some((subject_id) => this.operationOf(subject_id))) {
        return { outcome: "refused", reason: "erasing" };
      }
      this.storage.sql.exec(
        `INSERT INTO claims (permit_id, claim_id, claimed_at) VALUES (?, ?, ?)`,
        permit_id,
        claim_id,
        this.now().toISOString(),
      );
      return { outcome: "granted" };
    });
  }

  /**
   * Give a permit back. Idempotent. Once it is claimed this is the holder's word
   * that nothing more will come of it, so call it after the hand-over is over,
   * with the claim id.
   */
  closePermit(permit_id: string, claim_id?: string): ClosePermitResult {
    return this.storage.transactionSync((): ClosePermitResult => {
      const claim = this.claim(permit_id);
      if (claim && claim.claim_id !== (claim_id ?? null)) {
        return { outcome: "refused", reason: "claimed" };
      }
      if (claim?.settled_at) {
        // Keep the decision, and that the holder was still there after it.
        this.storage.sql.exec(
          `UPDATE claims SET holder_returned_at = coalesce(holder_returned_at, ?)
           WHERE permit_id = ?`,
          this.now().toISOString(),
          permit_id,
        );
        return { outcome: "closed" };
      }
      this.storage.sql.exec(
        `DELETE FROM claims WHERE permit_id = ?`,
        permit_id,
      );
      this.storage.sql.exec(
        `DELETE FROM permits WHERE permit_id = ?`,
        permit_id,
      );
      return { outcome: "closed" };
    });
  }

  /**
   * Claims that were not given back, oldest first, and those a person settled.
   * For the person who has to decide, with {@link settleClaim}.
   */
  claims(subject_id?: string): PermitClaim[] {
    return this.storage.sql
      .exec(
        `SELECT * FROM claims WHERE permit_id IN (
           SELECT permit_id FROM permits WHERE subject_id = coalesce(?, subject_id)
         ) ORDER BY claimed_at, permit_id`,
        subject_id ?? null,
      )
      .toArray()
      .map((row) => this.toClaim(claimRow.parse(row)));
  }

  /**
   * Record a person's decision that a claim can have no further effect, when its
   * holder is gone and can't give it back. Nothing checks the decision: if the
   * holder is still running, its result can come after the block is reported as
   * effective. Who, when and why are kept for good, and a decision can't be
   * changed.
   *
   * Never call this from a timer or because a claim is old.
   */
  settleClaim(permit_id: string, decision: ClaimDecision): SettleClaimResult {
    const { settled_by, reason } = claimDecisionSchema.parse(decision);
    return this.storage.transactionSync((): SettleClaimResult => {
      const claim = this.claim(permit_id);
      if (!claim) return { outcome: "refused", reason: "no_claim" };
      if (claim.settled_at) {
        return { outcome: "already_settled", claim: this.toClaim(claim) };
      }
      const settled = {
        ...claim,
        settled_by,
        settled_reason: reason,
        settled_at: this.now().toISOString(),
      };
      this.storage.sql.exec(
        `UPDATE claims SET settled_by = ?, settled_reason = ?, settled_at = ?
         WHERE permit_id = ?`,
        settled.settled_by,
        settled.settled_reason,
        settled.settled_at,
        permit_id,
      );
      return { outcome: "settled", claim: this.toClaim(settled) };
    });
  }

  /**
   * Record that a subject is to be erased and block it. Idempotent per subject.
   * Accepted while the tenant is closed too, since it only takes away access.
   */
  async intend(subject_id: string): Promise<IntendResult> {
    // The journal only takes opaque subject ids. Refuse anything else now
    // rather than when the entry is written.
    userSubjectSchema.shape.subject_id.parse(subject_id);
    const tenant = this.tenant();
    if (!tenant) return { outcome: "refused", reason: "not_initialized" };
    this.storage.sql.exec(
      `INSERT INTO operations (operation_id, subject_id, intended_at,
         fence_generation, permitted_until)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT (subject_id) DO NOTHING`,
      `op_${nanoid()}`,
      subject_id,
      this.now().toISOString(),
      tenant.highest_generation + 1,
      // A closed tenant has granted nothing in its current generation.
      tenant.open ? tenant.traffic_generation : tenant.traffic_generation - 1,
    );
    await this.storage.sync();
    const operation = this.operationOf(subject_id);
    if (!operation) throw new Error("The erasure intent was not stored");
    return { outcome: "intended", status: this.toStatus(operation) };
  }

  /**
   * Take back an intent and unblock the subject. Returns false, changing
   * nothing, once an entry has been reserved: it may be in the journal.
   */
  withdraw(operation_id: string): boolean {
    return this.storage.transactionSync(() => {
      const operation = this.operation(operation_id);
      if (
        !operation ||
        operation.journal_seq !== null ||
        this.reservation()?.operation_id === operation_id
      ) {
        return false;
      }
      this.storage.sql.exec(
        `DELETE FROM operations WHERE operation_id = ?`,
        operation_id,
      );
      return true;
    });
  }

  /**
   * Record that the subject's auth generation has reached
   * {@link ErasureStatus.fence_generation} in the database, so a write from an
   * earlier permit changes nothing there.
   *
   * Both values come from the primary of the tenant's current database, and are
   * read after the intent, in this order:
   *
   * 1. `installed_generation`: what `ErasureStorage.tenantGenerations.get` has
   * 2. `subject`: what `ErasureStorage.subjects.raiseGenerations` resolves with
   *
   * The number is the evidence: it is above every generation that a permit was
   * asked for with. That holds only as long as the database doesn't go down. A
   * restore can take it down, but needs a close, which changes the traffic
   * generation. So an answer from before the last close is refused. Never pair a
   * subject that was read earlier with a traffic generation that was read later:
   * nothing can tell that.
   *
   * A null subject means that the database has no such subject, for example after a restore
   * to before it was registered. That counts only if the tenant was closed since
   * the intent: earlier writes then fail on the traffic generation.
   *
   * It holds until the tenant is closed. After that the database may have been
   * restored to lower generations, so raise and confirm again.
   */
  confirmWritesFenced(
    operation_id: string,
    {
      installed_generation,
      subject,
    }: { installed_generation: number; subject: PermitSubject | null },
  ): FenceResult {
    const raised = subject && permitSubjectSchema.parse(subject);
    return this.storage.transactionSync((): FenceResult => {
      const operation = this.operation(operation_id);
      if (!operation) {
        return { outcome: "refused", reason: "unknown_operation" };
      }
      if (raised && raised.subject_id !== operation.subject_id) {
        throw new Error("The generations belong to another subject");
      }
      const tenant = this.tenant();
      // A closed tenant's database may still be restored.
      if (!tenant?.open) return { outcome: "refused", reason: "closed" };
      if (this.countClaims("earlier", operation.subject_id) > 0) {
        return { outcome: "refused", reason: "earlier_permit" };
      }
      if (installed_generation !== tenant.traffic_generation) {
        return { outcome: "refused", reason: "answer_outdated" };
      }
      if (!raised) {
        if (operation.permitted_until >= tenant.traffic_generation) {
          return { outcome: "refused", reason: "subject_missing" };
        }
      } else if (raised.auth_generation < operation.fence_generation) {
        return { outcome: "refused", reason: "generation_too_low" };
      }
      operation.fenced_generation = tenant.traffic_generation;
      this.storage.sql.exec(
        `UPDATE operations SET fenced_generation = ? WHERE operation_id = ?`,
        operation.fenced_generation,
        operation_id,
      );
      return { outcome: "confirmed", status: this.toStatus(operation) };
    });
  }

  /**
   * Make an intended erasure permanent. The caller has verified the subject and
   * its links after {@link confirmWritesFenced}. Idempotent: a decision is made
   * once, and a retry resolves with it.
   */
  async decide(operation_id: string): Promise<DecideResult> {
    let armed = false;
    for (;;) {
      const next = this.storage.transactionSync(() =>
        this.reserve(operation_id, armed),
      );
      if (next === "arm_first") {
        await this.arm(0);
        armed = true;
        continue;
      }
      if (next !== "unsettled") return next;
      const settled = await this.settle();
      // The alarm may have gone off by now.
      armed = false;
      if (settled === "pending") {
        // The alarm only completes the operation that holds the reservation.
        return this.reservation()?.operation_id === operation_id
          ? { outcome: "pending" }
          : { outcome: "refused", reason: "another_decision_pending" };
      }
      if (settled === "mismatch") {
        return { outcome: "refused", reason: "journal_mismatch" };
      }
      // Settled, possibly for another operation that was first in line.
    }
  }

  erasure(operation_id: string): ErasureStatus | null {
    const operation = this.operation(operation_id);
    return operation ? this.toStatus(operation) : null;
  }

  /**
   * Record that the local batch is verified in the tenant's database, so the
   * block holds for earlier work too. Refused while a claim for the subject is
   * unsettled, however old. Permits that were never claimed don't matter: a
   * claim is refused since the intent, and their writes are fenced off.
   */
  confirmBlockEffective(operation_id: string): ConfirmResult {
    return this.confirm(operation_id, "block_effective_at");
  }

  /**
   * Record that the live data of the subject is verified to be gone. Refused if
   * the tenant was closed since the writes were fenced off: confirm that again,
   * and verify the data in the database that is used now.
   */
  confirmLiveErased(operation_id: string): ConfirmResult {
    return this.confirm(operation_id, "live_erased_at");
  }

  /**
   * Finish an entry that was on its way when the last attempt ended. Call it
   * from the Durable Object's alarm. Does not reject because of R2: it
   * schedules the next attempt instead.
   */
  async alarm(): Promise<void> {
    if ((await this.settle()) !== "pending") return;
    // This may have joined an attempt that set its alarm before this one went
    // off, so there may be none left. Keep one that is set: its time counts
    // from the start of the attempt.
    if ((await this.storage.getAlarm()) !== null) return;
    const reservation = this.reservation();
    if (reservation) await this.arm(reservation.attempts - 1);
  }

  // --- internals -----------------------------------------------------------

  /** Reserves only once an alarm is set, so no reservation is left without. */
  private reserve(
    operation_id: string,
    armed: boolean,
  ): DecideResult | "unsettled" | "arm_first" {
    const operation = this.operation(operation_id);
    if (!operation) {
      return { outcome: "refused", reason: "unknown_operation" };
    }
    if (operation.journal_seq !== null) {
      return { outcome: "journalled", status: this.toStatus(operation) };
    }
    const reservation = this.reservation();
    if (reservation?.operation_id === operation_id) return "unsettled";
    if (reservation) return "unsettled";

    const tenant = this.tenant();
    if (!tenant?.open) return { outcome: "refused", reason: "closed" };
    if (!this.isFenced(operation)) {
      return { outcome: "refused", reason: "writes_not_fenced" };
    }
    if (!armed) return "arm_first";

    const seq = tenant.anchor_seq + 1;
    const body = serializeEntry({
      version: 1,
      tenant_id: tenant.tenant_id,
      previous_digest: tenant.anchor_digest,
      decision: tombstoneSchema.parse({
        kind: "user",
        entity_id: operation.subject_id,
        operation_id,
        journal_seq: seq,
        decided_at: this.now().toISOString(),
      }),
    });
    this.storage.sql.exec(
      `INSERT INTO reservation VALUES (1, ?, ?, ?, 0, 0)`,
      operation_id,
      seq,
      body,
    );
    return "unsettled";
  }

  private settle(): Promise<"settled" | "pending" | "mismatch"> {
    this.settling ??= this.settleReservation().finally(() => {
      this.settling = null;
    });
    return this.settling;
  }

  private async settleReservation(): Promise<
    "settled" | "pending" | "mismatch"
  > {
    const reservation = this.reservation();
    if (!reservation) return "settled";
    if (reservation.mismatch) return "mismatch";

    // Count the attempt and set the next alarm before R2 is called, so a crash
    // at any later point still leads to another attempt.
    this.storage.sql.exec(`UPDATE reservation SET attempts = attempts + 1`);
    await this.arm(reservation.attempts);
    // The entry must not be able to reach R2 before the reservation is on disk.
    await this.storage.sync();

    let written: Awaited<ReturnType<typeof writeEntry>>;
    let digest: string;
    try {
      written = await writeEntry(
        this.bucket,
        this.tenant_id,
        reservation.seq,
        reservation.body,
      );
      digest = await digestOf(reservation.body);
    } catch {
      return "pending";
    }
    if (written === "unconfirmed") return "pending";
    if (written === "mismatch") {
      // Somebody else wrote to this journal, or this state is an old copy.
      // Either way the anchor can't be trusted: close the tenant. An entry
      // never changes, so trying again can't help.
      this.storage.transactionSync(() => {
        this.storage.sql.exec(`UPDATE reservation SET mismatch = 1`);
        this.closeTenant();
      });
      await this.storage.sync();
      return "mismatch";
    }

    const entry = parseEntry(reservation.body);
    if (!entry) throw new Error("The reserved journal entry is malformed");
    this.storage.transactionSync(() => {
      this.storage.sql.exec(
        `UPDATE operations SET journal_seq = ?, decided_at = ?
         WHERE operation_id = ?`,
        reservation.seq,
        entry.decision.decided_at,
        reservation.operation_id,
      );
      this.storage.sql.exec(
        `UPDATE tenant SET anchor_seq = ?, anchor_digest = ?`,
        reservation.seq,
        digest,
      );
      this.storage.sql.exec(`DELETE FROM reservation`);
    });
    await this.storage.sync();
    return "settled";
  }

  /** Set the alarm for the attempt after this many earlier ones. */
  private async arm(attempts: number): Promise<void> {
    const delay = Math.min(
      FIRST_RETRY_MS * 2 ** Math.min(attempts, 10),
      MAX_RETRY_MS,
    );
    await this.storage.setAlarm(this.now().getTime() + delay);
  }

  private confirm(
    operation_id: string,
    state: "block_effective_at" | "live_erased_at",
  ): ConfirmResult {
    return this.storage.transactionSync((): ConfirmResult => {
      const operation = this.operation(operation_id);
      if (!operation) {
        return { outcome: "refused", reason: "unknown_operation" };
      }
      const previous =
        state === "block_effective_at"
          ? operation.decided_at
          : operation.block_effective_at;
      if (previous === null) return { outcome: "refused", reason: "too_early" };
      if (operation[state] === null) {
        // Also for the live data: it may have been restored since the block.
        if (!this.isFenced(operation)) {
          return { outcome: "refused", reason: "writes_not_fenced" };
        }
        if (
          state === "block_effective_at" &&
          this.countClaims("unsettled", operation.subject_id) > 0
        ) {
          return { outcome: "refused", reason: "unsettled_claims" };
        }
        operation[state] = this.now().toISOString();
        this.storage.sql.exec(
          `UPDATE operations SET ${state} = ? WHERE operation_id = ?`,
          operation[state],
          operation_id,
        );
      }
      return { outcome: "confirmed", status: this.toStatus(operation) };
    });
  }

  private closeTenant(): void {
    this.storage.sql.exec(
      `UPDATE tenant SET open = 0, traffic_generation = traffic_generation + 1,
         verified_seq = 0, verified_digest = NULL`,
    );
    this.storage.sql.exec(
      `DELETE FROM permits
       WHERE permit_id NOT IN (SELECT permit_id FROM claims)`,
    );
  }

  private setVerified(position: JournalPosition): void {
    this.storage.sql.exec(
      `UPDATE tenant SET verified_seq = ?, verified_digest = ?`,
      position.seq,
      position.digest,
    );
  }

  private openHindrance():
    | "unsettled_decision"
    | "journal_mismatch"
    | "unsettled_claims"
    | null {
    const reservation = this.reservation();
    if (reservation) {
      return reservation.mismatch ? "journal_mismatch" : "unsettled_decision";
    }
    return this.countClaims("unsettled") > 0 ? "unsettled_claims" : null;
  }

  private tenant() {
    const [row] = this.storage.sql.exec(`SELECT * FROM tenant`).toArray();
    return row ? tenantRow.parse(row) : null;
  }

  private reservation() {
    const [row] = this.storage.sql.exec(`SELECT * FROM reservation`).toArray();
    return row ? reservationRow.parse(row) : null;
  }

  private operation(operation_id: string) {
    const [row] = this.storage.sql
      .exec(`SELECT * FROM operations WHERE operation_id = ?`, operation_id)
      .toArray();
    return row ? operationRow.parse(row) : null;
  }

  private operationOf(subject_id: string) {
    const [row] = this.storage.sql
      .exec(`SELECT * FROM operations WHERE subject_id = ?`, subject_id)
      .toArray();
    return row ? operationRow.parse(row) : null;
  }

  private claim(permit_id: string) {
    const [row] = this.storage.sql
      .exec(`SELECT * FROM claims WHERE permit_id = ?`, permit_id)
      .toArray();
    return row ? claimRow.parse(row) : null;
  }

  private subjectsOf(permit_id: string): string[] {
    return this.storage.sql
      .exec(
        `SELECT subject_id FROM permits WHERE permit_id = ? ORDER BY subject_id`,
        permit_id,
      )
      .toArray()
      .map((row) => z.object({ subject_id: z.string() }).parse(row).subject_id);
  }

  /**
   * Claims on a subject, or all. `earlier`: unsettled, and from before claims
   * existed.
   */
  private countClaims(
    kind: "unsettled" | "earlier" | "settled",
    subject_id?: string,
  ): number {
    const condition = {
      unsettled: "claims.settled_at IS NULL",
      earlier: "claims.settled_at IS NULL AND claims.claim_id IS NULL",
      settled: "claims.settled_at IS NOT NULL",
    }[kind];
    return this.count(
      `SELECT count(DISTINCT permit_id) AS n FROM claims
       JOIN permits USING (permit_id)
       WHERE subject_id = coalesce(?, subject_id) AND ${condition}`,
      subject_id ?? null,
    );
  }

  private countOpenPermits(): number {
    return this.count(
      `SELECT count(DISTINCT permit_id) AS n FROM permits
       WHERE permit_id NOT IN (SELECT permit_id FROM claims)`,
    );
  }

  private count(query: string, ...bindings: (string | number | null)[]) {
    const [row] = this.storage.sql.exec(query, ...bindings).toArray();
    return z.object({ n: z.number() }).parse(row).n;
  }

  private isFenced(operation: z.infer<typeof operationRow>): boolean {
    return operation.fenced_generation === this.tenant()?.traffic_generation;
  }

  private toClaim(claim: z.infer<typeof claimRow>): PermitClaim {
    const { settled_by, settled_reason, settled_at } = claim;
    return {
      permit_id: claim.permit_id,
      subject_ids: this.subjectsOf(claim.permit_id),
      claimed_at: claim.claimed_at,
      settled:
        settled_by === null || settled_reason === null || settled_at === null
          ? null
          : {
              settled_by,
              reason: settled_reason,
              settled_at,
              holder_returned_at: claim.holder_returned_at,
            },
    };
  }

  private toStatus(operation: z.infer<typeof operationRow>): ErasureStatus {
    const { operation_id, subject_id, journal_seq, decided_at } = operation;
    return {
      operation_id,
      subject_id,
      intended_at: operation.intended_at,
      fence_generation: operation.fence_generation,
      writes_fenced: this.isFenced(operation),
      unsettled_claims: this.countClaims("unsettled", subject_id),
      claims_settled_by_decision: this.countClaims("settled", subject_id),
      decision:
        journal_seq === null || decided_at === null
          ? null
          : {
              kind: "user",
              entity_id: subject_id,
              operation_id,
              journal_seq,
              decided_at,
            },
      block_effective_at: operation.block_effective_at,
      live_erased_at: operation.live_erased_at,
      recovery_passed_at: null,
    };
  }
}
