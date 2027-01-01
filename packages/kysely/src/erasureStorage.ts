import { Kysely, MysqlAdapter, sql } from "kysely";
import { nanoid } from "nanoid";
import {
  FIRST_USER_KEY_VERSION,
  erasureStepSchema,
  isUniqueViolation,
  tenantGenerationSchema,
  tombstoneSchema,
  userKeyInsertSchema,
  userKeySchema,
  userSubjectSchema,
  type ErasureStep,
  type ErasureStorage,
  type SubjectGuard,
  type TenantGeneration,
  type Tombstone,
  type UserKey,
  type UserSubject,
} from "@authhero/adapter-interfaces";
import { Database } from "./db";
import { removeNullProperties } from "./helpers/remove-nulls";
import { retryLockConflicts } from "./helpers/retry-lock-conflicts";

const STEP_INSERT_CHUNK = 100;

// The PlanetScale driver returns bigint columns as strings, hence Number().

function subjectFromRow(row: Database["user_subjects"]): UserSubject {
  return userSubjectSchema.parse(
    removeNullProperties({
      ...row,
      auth_generation: Number(row.auth_generation),
      link_revision: Number(row.link_revision),
    }),
  );
}

function keyFromRow(row: Omit<Database["user_keys"], "tenant_id">): UserKey {
  return userKeySchema.parse({ ...row, key_version: Number(row.key_version) });
}

function stepFromRow(row: Database["erasure_steps"]): ErasureStep {
  return erasureStepSchema.parse(
    removeNullProperties({ ...row, attempts: Number(row.attempts) }),
  );
}

/**
 * An error for a failed key write that names only the database's error code.
 * mysql2 puts the statement with its values into the error, and PlanetScale
 * puts them into the message: here that is the wrapped key, and errors end up
 * in logs. So neither the message nor the error itself is passed on.
 */
function keyWriteError(error: unknown): Error {
  let code = "";
  if (typeof error === "object" && error !== null) {
    if ("code" in error && /^[A-Z][A-Z0-9_]{0,63}$/.test(String(error.code))) {
      code = String(error.code);
    } else if ("message" in error) {
      code = /\(errno \d{1,5}\)/.exec(String(error.message))?.[0] ?? "";
    }
  }
  return new Error(
    code ? `Storing a user key failed: ${code}` : "Storing a user key failed",
  );
}

/** Run an insert and resolve false if a unique key already has the row. */
async function inserted(insert: () => Promise<unknown>): Promise<boolean> {
  try {
    await retryLockConflicts(insert);
    return true;
  } catch (error) {
    if (isUniqueViolation(error)) return false;
    throw error;
  }
}

/**
 * Storage for wrapped per-user data keys and permanent erasure, for databases
 * that many tenants share. See `ErasureStorage` for the contract.
 *
 * Every write that changes a subject, or removes or adds one of its keys, has to
 * lock the subject's row in `user_subjects` first, before it writes a tombstone
 * or touches `user_keys`. `insertFirst` does the same, so the two run one after
 * the other and don't deadlock on the same subject.
 *
 * InnoDB also locks the gaps between rows, which neighbouring rows share, so a
 * write can still lose a deadlock against one for another subject. Every write
 * here is therefore repeated after a lock conflict, always as a whole: see
 * `retryLockConflicts`. Other transactions on these tables need the same.
 *
 * Ids compare by bytes, also where `users` ignores case. So register a subject
 * with the `user_id` as it is stored in `users`, not as a request spelled it.
 *
 * It needs interactive transactions and starts its own, so `db` can't be a
 * transaction.
 */
export function createErasureStorage(db: Kysely<Database>): ErasureStorage {
  if (db.isTransaction) {
    throw new Error("The erasure storage can't be created on a transaction");
  }
  // SQLite has one writer at a time and no locking reads.
  const mysql = db.getExecutor().adapter instanceof MysqlAdapter;

  async function getGeneration(
    tenant_id: string,
  ): Promise<TenantGeneration | null> {
    const row = await db
      .selectFrom("tenant_generations")
      .selectAll()
      .where("tenant_id", "=", tenant_id)
      .executeTakeFirst();
    return row
      ? tenantGenerationSchema.parse({
          ...row,
          traffic_generation: Number(row.traffic_generation),
        })
      : null;
  }

  async function getSubject(
    tenant_id: string,
    column: "subject_id" | "user_id",
    id: string,
  ): Promise<UserSubject | null> {
    const row = await db
      .selectFrom("user_subjects")
      .selectAll()
      .where("tenant_id", "=", tenant_id)
      .where(column, "=", id)
      .executeTakeFirst();
    return row ? subjectFromRow(row) : null;
  }

  async function getTombstone(
    tenant_id: string,
    kind: Tombstone["kind"],
    entity_id: string,
  ): Promise<Tombstone | null> {
    const row = await db
      .selectFrom("tombstones")
      .selectAll()
      .where("tenant_id", "=", tenant_id)
      .where("kind", "=", kind)
      .where("entity_id", "=", entity_id)
      .executeTakeFirst();
    return row
      ? tombstoneSchema.parse({ ...row, journal_seq: Number(row.journal_seq) })
      : null;
  }

  function keysOf(
    executor: Kysely<Database>,
    tenant_id: string,
    subject_id: string,
    purpose: string,
  ) {
    return executor
      .selectFrom("user_keys")
      .select([
        "user_keys.key_id",
        "user_keys.subject_id",
        "user_keys.purpose",
        "user_keys.key_version",
        "user_keys.wrapped_dek",
        "user_keys.kek_id",
        "user_keys.created_at",
      ])
      .where("user_keys.tenant_id", "=", tenant_id)
      .where("user_keys.subject_id", "=", subject_id)
      .where("user_keys.purpose", "=", purpose)
      .orderBy("user_keys.key_version", "desc")
      .limit(1);
  }

  /** Keys of a subject that has no tombstone, checked in the same statement. */
  function readableKeysOf(
    tenant_id: string,
    subject_id: string,
    purpose: string,
  ) {
    return keysOf(db, tenant_id, subject_id, purpose).where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("tombstones")
            .select("tombstones.entity_id")
            .where("tombstones.tenant_id", "=", tenant_id)
            .where("tombstones.kind", "=", "user")
            .where("tombstones.entity_id", "=", subject_id),
        ),
      ),
    );
  }

  /** The active key, with every condition in the one statement. */
  async function getActiveKey(
    tenant_id: string,
    subject_id: string,
    purpose: string,
    guard: SubjectGuard,
  ): Promise<UserKey | null> {
    const row = await readableKeysOf(tenant_id, subject_id, purpose)
      .innerJoin("user_subjects", (join) =>
        join
          .onRef("user_subjects.tenant_id", "=", "user_keys.tenant_id")
          .onRef("user_subjects.subject_id", "=", "user_keys.subject_id"),
      )
      .innerJoin(
        "tenant_generations",
        "tenant_generations.tenant_id",
        "user_keys.tenant_id",
      )
      .where("user_subjects.status", "=", "active")
      .where("user_subjects.auth_generation", "=", guard.auth_generation)
      .where(
        "tenant_generations.traffic_generation",
        "=",
        guard.traffic_generation,
      )
      .executeTakeFirst();
    return row ? keyFromRow(row) : null;
  }

  /**
   * Lock what the approval depends on and check it. On MySQL these are locking
   * reads: they see the latest committed rows, not a snapshot, and nothing they
   * checked can change before the transaction ends. The lock on the absent
   * tombstone relies on MySQL's default isolation level, REPEATABLE READ. The
   * one on the subject doesn't.
   */
  async function lockLiveSubject(
    trx: Kysely<Database>,
    tenant_id: string,
    subject_id: string,
    guard: SubjectGuard,
  ): Promise<boolean> {
    const subject = await trx
      .selectFrom("user_subjects")
      .select(["status", "auth_generation"])
      .where("tenant_id", "=", tenant_id)
      .where("subject_id", "=", subject_id)
      .$if(mysql, (qb) => qb.forUpdate())
      .executeTakeFirst();
    if (
      subject?.status !== "active" ||
      Number(subject.auth_generation) !== guard.auth_generation
    ) {
      return false;
    }
    // Shared, since every first key of the tenant reads this one row.
    const tenant = await trx
      .selectFrom("tenant_generations")
      .select("traffic_generation")
      .where("tenant_id", "=", tenant_id)
      .$if(mysql, (qb) => qb.forShare())
      .executeTakeFirst();
    if (Number(tenant?.traffic_generation) !== guard.traffic_generation) {
      return false;
    }
    const tombstone = await trx
      .selectFrom("tombstones")
      .select("entity_id")
      .where("tenant_id", "=", tenant_id)
      .where("kind", "=", "user")
      .where("entity_id", "=", subject_id)
      .$if(mysql, (qb) => qb.forShare())
      .executeTakeFirst();
    return !tombstone;
  }

  return {
    tenantGenerations: {
      get: getGeneration,

      async install(tenant_id, traffic_generation) {
        const row = tenantGenerationSchema.parse({
          tenant_id,
          traffic_generation,
          updated_at: new Date().toISOString(),
        });
        const { updated_at } = row;
        const insert = db.insertInto("tenant_generations").values(row);
        // An upsert, because a plain insert takes a shared lock on a row that
        // was just deleted, and competing calls deadlock when each then needs
        // it for itself. An upsert locks it exclusively, so they queue.
        const upsert = mysql
          ? insert.onDuplicateKeyUpdate({
              // MySQL assigns from left to right: this compares the old value.
              updated_at: sql<string>`if(traffic_generation < ${traffic_generation}, ${updated_at}, updated_at)`,
              traffic_generation: sql<number>`greatest(traffic_generation, ${traffic_generation})`,
            })
          : insert.onConflict((oc) =>
              oc
                .column("tenant_id")
                .doUpdateSet({ traffic_generation, updated_at })
                .where(
                  "tenant_generations.traffic_generation",
                  "<",
                  traffic_generation,
                ),
            );
        await retryLockConflicts(() => upsert.execute());
        const stored = await getGeneration(tenant_id);
        if (!stored) throw new Error("The tenant generation was not stored");
        return stored;
      },
    },

    subjects: {
      async register(tenant_id, user_id) {
        const existing = await getSubject(tenant_id, "user_id", user_id);
        if (existing) return existing;

        const now = new Date().toISOString();
        await inserted(() =>
          db
            .insertInto("user_subjects")
            .values({
              tenant_id,
              subject_id: `sub_${nanoid()}`,
              user_id,
              status: "active",
              auth_generation: 1,
              link_revision: 0,
              created_at: now,
              updated_at: now,
            })
            .execute(),
        );
        const stored = await getSubject(tenant_id, "user_id", user_id);
        if (!stored) throw new Error("The user subject was not stored");
        return stored;
      },

      get: (tenant_id, subject_id) =>
        getSubject(tenant_id, "subject_id", subject_id),

      getByUserId: (tenant_id, user_id) =>
        getSubject(tenant_id, "user_id", user_id),

      async raiseGenerations(tenant_id, subject_id, at_least) {
        const floor = userSubjectSchema.shape.auth_generation.parse(at_least);
        // Waits for whoever holds the subject's row, so a write that was
        // approved earlier is either committed by now or refused.
        const update = db
          .updateTable("user_subjects")
          .set((eb) => ({
            // MySQL and SQLite have different names for the larger of two.
            auth_generation: eb
              .case()
              .when("auth_generation", ">=", floor)
              .then(eb("auth_generation", "+", 1))
              .else(floor)
              .end(),
            link_revision: eb("link_revision", "+", 1),
            updated_at: new Date().toISOString(),
          }))
          .where("tenant_id", "=", tenant_id)
          .where("subject_id", "=", subject_id);
        await retryLockConflicts(() => update.execute());
        // A competing call can have raised them further. That is as good.
        return getSubject(tenant_id, "subject_id", subject_id);
      },
    },

    keys: {
      async insertFirst(tenant_id, key, guard) {
        const candidate = userKeyInsertSchema.parse(key);
        const { subject_id, purpose } = candidate;

        // Nearly every call finds a key, and one read is enough for that.
        const active = await getActiveKey(
          tenant_id,
          subject_id,
          purpose,
          guard,
        );
        if (active) return active;

        try {
          const store = async (trx: Kysely<Database>) => {
            if (!(await lockLiveSubject(trx, tenant_id, subject_id, guard))) {
              return null;
            }
            // The first plain read of the transaction, so its snapshot is from
            // after the lock and contains the key of whoever held it before.
            const existing = await keysOf(
              trx,
              tenant_id,
              subject_id,
              purpose,
            ).executeTakeFirst();
            if (existing) return keyFromRow(existing);

            const row = {
              ...candidate,
              key_version: FIRST_USER_KEY_VERSION,
              created_at: new Date().toISOString(),
            };
            await trx
              .insertInto("user_keys")
              .values({ tenant_id, ...row })
              .execute();
            return row;
          };
          // The whole transaction again, so that it checks everything again:
          // the subject may have been erased since.
          return await retryLockConflicts(() =>
            db.transaction().execute(store),
          );
        } catch (error) {
          throw keyWriteError(error);
        }
      },

      async get(tenant_id, subject_id, purpose, key_id) {
        const row = await readableKeysOf(tenant_id, subject_id, purpose)
          .where("user_keys.key_id", "=", key_id)
          .executeTakeFirst();
        return row ? keyFromRow(row) : null;
      },
    },

    tombstones: {
      async record(tenant_id, tombstone) {
        const decision = tombstoneSchema.parse(tombstone);
        // The entity, the operation and the journal position are each unique.
        const insert = db
          .insertInto("tombstones")
          .values({ tenant_id, ...decision });
        if (await inserted(() => insert.execute())) {
          return { outcome: "recorded", tombstone: decision };
        }

        // Tombstones never change, so reading it afterwards is safe.
        const stored = await getTombstone(
          tenant_id,
          decision.kind,
          decision.entity_id,
        );
        return stored &&
          stored.operation_id === decision.operation_id &&
          stored.journal_seq === decision.journal_seq &&
          stored.decided_at === decision.decided_at
          ? { outcome: "already_recorded", tombstone: stored }
          : { outcome: "conflict" };
      },

      get: getTombstone,
    },

    steps: {
      async schedule(tenant_id, operation_id, steps, next_attempt_at) {
        const rows = steps.map((step) => {
          const parsed = erasureStepSchema.parse({
            operation_id,
            step,
            attempts: 0,
            next_attempt_at,
          });
          return { tenant_id, ...parsed };
        });
        for (let i = 0; i < rows.length; i += STEP_INSERT_CHUNK) {
          const insert = db
            .insertInto("erasure_steps")
            .values(rows.slice(i, i + STEP_INSERT_CHUNK));
          // Not INSERT IGNORE on MySQL: that would hide other errors as well.
          const upsert = mysql
            ? insert.onDuplicateKeyUpdate((eb) => ({
                step: eb.ref("erasure_steps.step"),
              }))
            : insert.onConflict((oc) => oc.doNothing());
          await retryLockConflicts(() => upsert.execute());
        }
      },

      async list(tenant_id, operation_id) {
        const rows = await db
          .selectFrom("erasure_steps")
          .selectAll()
          .where("tenant_id", "=", tenant_id)
          .where("operation_id", "=", operation_id)
          .orderBy("step")
          .execute();
        return rows.map(stepFromRow);
      },

      async listDue(tenant_id, { now, limit }) {
        const due = erasureStepSchema.shape.next_attempt_at.unwrap().parse(now);
        const rows = await db
          .selectFrom("erasure_steps")
          .selectAll()
          .where("tenant_id", "=", tenant_id)
          .where("done_at", "is", null)
          .where("next_attempt_at", "<=", due)
          .orderBy("next_attempt_at")
          .orderBy("operation_id")
          .orderBy("step")
          .limit(limit)
          .execute();
        return rows.map(stepFromRow);
      },

      async recordFailure(tenant_id, operation_id, step, failure) {
        const { last_error_code, next_attempt_at } = erasureStepSchema
          .pick({ last_error_code: true, next_attempt_at: true })
          .required()
          .parse({
            last_error_code: failure.error_code,
            next_attempt_at: failure.next_attempt_at,
          });
        const update = db
          .updateTable("erasure_steps")
          .set((eb) => ({
            attempts: eb("attempts", "+", 1),
            last_error_code,
            next_attempt_at,
          }))
          .where("tenant_id", "=", tenant_id)
          .where("operation_id", "=", operation_id)
          .where("step", "=", step)
          .where("done_at", "is", null);
        const result = await retryLockConflicts(() =>
          update.executeTakeFirst(),
        );
        return result.numUpdatedRows > 0n;
      },

      async complete(tenant_id, operation_id, step, done_at) {
        const receipt = erasureStepSchema.parse({
          operation_id,
          step,
          attempts: 0,
          done_at,
        });
        const finished = { next_attempt_at: null, last_error_code: null };
        const insert = db
          .insertInto("erasure_steps")
          .values({ tenant_id, ...receipt });
        // One statement, as in `install`. A step that is done keeps its receipt.
        const upsert = mysql
          ? insert.onDuplicateKeyUpdate({
              done_at: sql<string>`coalesce(done_at, ${done_at})`,
              ...finished,
            })
          : insert.onConflict((oc) =>
              oc
                .columns(["tenant_id", "operation_id", "step"])
                .doUpdateSet({ done_at, ...finished })
                .where("erasure_steps.done_at", "is", null),
            );
        await retryLockConflicts(() => upsert.execute());
        const stored = await db
          .selectFrom("erasure_steps")
          .selectAll()
          .where("tenant_id", "=", tenant_id)
          .where("operation_id", "=", operation_id)
          .where("step", "=", step)
          .executeTakeFirst();
        if (!stored) throw new Error("The erasure step was not stored");
        return stepFromRow(stored);
      },
    },
  };
}
