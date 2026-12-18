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
];

const tenantRow = z.object({
  tenant_id: z.string(),
  open: z.number(),
  traffic_generation: z.number(),
  anchor_seq: z.number(),
  anchor_digest: z.string().nullable(),
  verified_seq: z.number(),
  verified_digest: z.string().nullable(),
});

const operationRow = z.object({
  operation_id: z.string(),
  subject_id: z.string(),
  intended_at: z.string(),
  journal_seq: z.number().nullable(),
  decided_at: z.string().nullable(),
  block_effective_at: z.string().nullable(),
  live_erased_at: z.string().nullable(),
});

const reservationRow = z.object({
  operation_id: z.string(),
  seq: z.number(),
  body: z.string(),
  attempts: z.number(),
  mismatch: z.number(),
});

const permitRow = z.object({
  subject_id: z.string(),
  traffic_generation: z.number(),
  changes_links: z.number(),
});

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
   * Work from before the intent may still change the subject's links. Verify
   * them only once this is false: it then stays false, as no new permit is
   * granted.
   */
  links_changing: boolean;
  /** 1. The decision is in the journal, for good. Null: not confirmed yet. */
  decision: Tombstone | null;
  /** 2. Work that was already running can no longer take effect. */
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
  open_permits: number;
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
      | "open_permits"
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
      /** A permit that may change the subject's links is still out. */
      | "links_changing"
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
  | Refused<"closed" | "erasing">;

export type ConfirmResult =
  | { outcome: "confirmed"; status: ErasureStatus }
  | Refused<"unknown_operation" | "too_early" | "open_permits">;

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
        `INSERT INTO tenant VALUES (1, ?, 0, 1, 0, NULL, 0, NULL)
         ON CONFLICT (id) DO NOTHING`,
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
      open_permits: this.countPermits(),
    };
  }

  /**
   * Refuse new permits and decisions, and raise the traffic generation. Also
   * stops an {@link open} that is under way. An entry that is already reserved
   * is still settled.
   */
  close(): BlockServiceStatus | null {
    this.storage.transactionSync(() => this.closeTenant());
    return this.status();
  }

  /**
   * Open the tenant once its whole journal has been read back and matches the
   * anchor. A long journal takes several calls, `limit` entries each.
   */
  async open({ limit = 500 }: { limit?: number } = {}): Promise<OpenResult> {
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
      // permit or reservation can have been added to a closed tenant.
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
   * Ask to carry out work for a subject. Refused while the tenant is closed and
   * from the moment an erasure of the subject is intended. Every permit has to
   * be given back with {@link closePermit}; none expires, because a caller that
   * went silent may still be working.
   *
   * Work that links or unlinks identities needs a permit with `changes_links`
   * for every subject involved. Only those hold back a decision.
   */
  openPermit(
    subject_id: string,
    { changes_links = false }: { changes_links?: boolean } = {},
  ): PermitResult {
    return this.storage.transactionSync((): PermitResult => {
      const tenant = this.tenant();
      if (!tenant?.open) return { outcome: "refused", reason: "closed" };
      if (this.operationOf(subject_id)) {
        return { outcome: "refused", reason: "erasing" };
      }
      const permit_id = `permit_${nanoid()}`;
      this.storage.sql.exec(
        `INSERT INTO permits VALUES (?, ?, ?, ?)`,
        permit_id,
        subject_id,
        tenant.traffic_generation,
        changes_links ? 1 : 0,
      );
      return {
        outcome: "granted",
        permit_id,
        traffic_generation: tenant.traffic_generation,
      };
    });
  }

  /** Last check before a result is handed over. Keep the permit until after. */
  permitHolds(permit_id: string): boolean {
    const [row] = this.storage.sql
      .exec(`SELECT * FROM permits WHERE permit_id = ?`, permit_id)
      .toArray();
    const tenant = this.tenant();
    if (!row || !tenant?.open) return false;
    const permit = permitRow.parse(row);
    return (
      permit.traffic_generation === tenant.traffic_generation &&
      !this.operationOf(permit.subject_id)
    );
  }

  closePermit(permit_id: string): void {
    this.storage.sql.exec(`DELETE FROM permits WHERE permit_id = ?`, permit_id);
  }

  /**
   * Record that a subject is to be erased and block it. Idempotent per subject.
   * Accepted while the tenant is closed too, since it only takes away access.
   */
  async intend(subject_id: string): Promise<IntendResult> {
    // The journal only takes opaque subject ids. Refuse anything else now
    // rather than when the entry is written.
    userSubjectSchema.shape.subject_id.parse(subject_id);
    if (!this.tenant()) {
      return { outcome: "refused", reason: "not_initialized" };
    }
    this.storage.sql.exec(
      `INSERT INTO operations (operation_id, subject_id, intended_at)
       VALUES (?, ?, ?) ON CONFLICT (subject_id) DO NOTHING`,
      `op_${nanoid()}`,
      subject_id,
      this.now().toISOString(),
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
   * Make an intended erasure permanent. The caller has verified the subject and
   * its links after {@link ErasureStatus.links_changing} was false. Idempotent:
   * a decision is made once, and a retry resolves with it.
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
   * block holds for earlier work too. Refused while a permit for the subject is
   * still out, however old.
   */
  confirmBlockEffective(operation_id: string): ConfirmResult {
    return this.confirm(operation_id, "block_effective_at");
  }

  /** Record that the live data of the subject is verified to be gone. */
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
    // Before waiting for another operation: the links could change meanwhile,
    // after the caller has verified them.
    if (this.countPermits(operation.subject_id, true) > 0) {
      return { outcome: "refused", reason: "links_changing" };
    }
    if (reservation) return "unsettled";

    const tenant = this.tenant();
    if (!tenant?.open) return { outcome: "refused", reason: "closed" };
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
        if (this.countPermits(operation.subject_id) > 0) {
          return { outcome: "refused", reason: "open_permits" };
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
    | "open_permits"
    | null {
    const reservation = this.reservation();
    if (reservation) {
      return reservation.mismatch ? "journal_mismatch" : "unsettled_decision";
    }
    return this.countPermits() > 0 ? "open_permits" : null;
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

  private countPermits(subject_id?: string, linksOnly = false): number {
    const [row] = this.storage.sql
      .exec(
        `SELECT count(*) AS n FROM permits
         WHERE subject_id = coalesce(?, subject_id) AND changes_links >= ?`,
        subject_id ?? null,
        linksOnly ? 1 : 0,
      )
      .toArray();
    return z.object({ n: z.number() }).parse(row).n;
  }

  private toStatus(operation: z.infer<typeof operationRow>): ErasureStatus {
    const { operation_id, subject_id, journal_seq, decided_at } = operation;
    return {
      operation_id,
      subject_id,
      intended_at: operation.intended_at,
      links_changing: this.countPermits(subject_id, true) > 0,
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
