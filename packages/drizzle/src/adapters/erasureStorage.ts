import {
  and,
  asc,
  desc,
  eq,
  isNull,
  lt,
  lte,
  notExists,
  sql,
} from "drizzle-orm";
import { nanoid } from "nanoid";
import {
  FIRST_USER_KEY_VERSION,
  erasureStepSchema,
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
  type UserKeyInsert,
  type UserSubject,
} from "@authhero/adapter-interfaces";
import {
  erasureSteps,
  tenantGenerations,
  tombstones,
  userKeys,
  userSubjects,
} from "../schema/sqlite";
import { removeNullProperties } from "../helpers/transform";
import { queueDirectWrites, runAtomicWrites } from "./atomic";
import type { DrizzleDb } from "./types";

// Rows per insert: D1 allows at most 100 bound parameters per statement.
const STEP_INSERT_CHUNK = 20;

function subjectFromRow(row: typeof userSubjects.$inferSelect): UserSubject {
  return userSubjectSchema.parse(removeNullProperties(row));
}

function stepFromRow(row: typeof erasureSteps.$inferSelect): ErasureStep {
  return erasureStepSchema.parse(removeNullProperties(row));
}

/** The rows a statement in an atomic write returned. */
function rowsOf(result: unknown): unknown[] {
  return Array.isArray(result) ? result : [];
}

/**
 * The driver's own message for a failed key write. drizzle wraps driver errors
 * in one whose message and properties carry the bound parameters, here the
 * wrapped key, and those end up in logs. So neither the wrapper nor the cause
 * is passed on.
 */
function keyWriteError(error: unknown, wrapped_dek: string): Error {
  let current: unknown = error;
  while (current instanceof Error && current.cause instanceof Error) {
    current = current.cause;
  }
  const message = current instanceof Error ? current.message : "";
  const safe =
    message !== "" &&
    !message.startsWith("Failed query:") &&
    !message.includes(wrapped_dek);
  return new Error(
    safe
      ? `Storing a user key failed: ${message}`
      : "Storing a user key failed",
  );
}

/**
 * Storage for wrapped per-user data keys and permanent erasure, in the tenant's
 * own database. See `ErasureStorage` for the contract.
 *
 * Only for a tenant that has a database of its own. Never create it on the
 * control plane's database, which may not hold rows per user. Tenants that share
 * a MySQL database use `createErasureStorage` from the kysely adapter.
 */
export function createErasureStorage(connection: DrizzleDb): ErasureStorage {
  // Not built by createAdapters, so it can't rely on that for this.
  const db = queueDirectWrites(connection);

  function noUserTombstone(tenant_id: string, subject_id: string) {
    return notExists(
      db
        .select({ found: sql`1` })
        .from(tombstones)
        .where(
          and(
            eq(tombstones.tenant_id, tenant_id),
            eq(tombstones.kind, "user"),
            eq(tombstones.entity_id, subject_id),
          ),
        ),
    );
  }

  /** Conditions on user_subjects joined with tenant_generations. */
  function liveSubject(
    tenant_id: string,
    subject_id: string,
    guard: SubjectGuard,
  ) {
    return and(
      eq(userSubjects.tenant_id, tenant_id),
      eq(userSubjects.subject_id, subject_id),
      eq(userSubjects.status, "active"),
      eq(userSubjects.auth_generation, guard.auth_generation),
      eq(tenantGenerations.traffic_generation, guard.traffic_generation),
      noUserTombstone(tenant_id, subject_id),
    );
  }

  async function getSubjectByUserId(
    tenant_id: string,
    user_id: string,
  ): Promise<UserSubject | null> {
    const row = await db
      .select()
      .from(userSubjects)
      .where(
        and(
          eq(userSubjects.tenant_id, tenant_id),
          eq(userSubjects.user_id, user_id),
        ),
      )
      .get();
    return row ? subjectFromRow(row) : null;
  }

  async function getTombstone(
    tenant_id: string,
    kind: Tombstone["kind"],
    entity_id: string,
  ): Promise<Tombstone | null> {
    const row = await db
      .select()
      .from(tombstones)
      .where(
        and(
          eq(tombstones.tenant_id, tenant_id),
          eq(tombstones.kind, kind),
          eq(tombstones.entity_id, entity_id),
        ),
      )
      .get();
    return row ? tombstoneSchema.parse(row) : null;
  }

  async function getGeneration(
    tenant_id: string,
  ): Promise<TenantGeneration | null> {
    const row = await db
      .select()
      .from(tenantGenerations)
      .where(eq(tenantGenerations.tenant_id, tenant_id))
      .get();
    return row ? tenantGenerationSchema.parse(row) : null;
  }

  function stepMatches(tenant_id: string, operation_id: string, step: string) {
    return and(
      eq(erasureSteps.tenant_id, tenant_id),
      eq(erasureSteps.operation_id, operation_id),
      eq(erasureSteps.step, step),
    );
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
        await db
          .insert(tenantGenerations)
          .values(row)
          .onConflictDoUpdate({
            target: tenantGenerations.tenant_id,
            set: {
              traffic_generation: row.traffic_generation,
              updated_at: row.updated_at,
            },
            setWhere: lt(
              tenantGenerations.traffic_generation,
              row.traffic_generation,
            ),
          });
        const stored = await getGeneration(tenant_id);
        if (!stored) throw new Error("The tenant generation was not stored");
        return stored;
      },
    },

    subjects: {
      async register(tenant_id, user_id) {
        const now = new Date().toISOString();
        await db
          .insert(userSubjects)
          .values({
            tenant_id,
            subject_id: `sub_${nanoid()}`,
            user_id,
            created_at: now,
            updated_at: now,
          })
          .onConflictDoNothing({
            target: [userSubjects.tenant_id, userSubjects.user_id],
          });
        const stored = await getSubjectByUserId(tenant_id, user_id);
        if (!stored) throw new Error("The user subject was not stored");
        return stored;
      },

      async get(tenant_id, subject_id) {
        const row = await db
          .select()
          .from(userSubjects)
          .where(
            and(
              eq(userSubjects.tenant_id, tenant_id),
              eq(userSubjects.subject_id, subject_id),
            ),
          )
          .get();
        return row ? subjectFromRow(row) : null;
      },

      getByUserId: getSubjectByUserId,

      async raiseGenerations(tenant_id, subject_id, at_least) {
        const floor = userSubjectSchema.shape.auth_generation.parse(at_least);
        const [row] = await db
          .update(userSubjects)
          .set({
            auth_generation: sql`max(${userSubjects.auth_generation} + 1, ${floor})`,
            link_revision: sql`${userSubjects.link_revision} + 1`,
            updated_at: new Date().toISOString(),
          })
          .where(
            and(
              eq(userSubjects.tenant_id, tenant_id),
              eq(userSubjects.subject_id, subject_id),
            ),
          )
          .returning();
        return row ? subjectFromRow(row) : null;
      },
    },

    keys: {
      async insertFirst(
        tenant_id: string,
        key: UserKeyInsert,
        guard: SubjectGuard,
      ): Promise<UserKey | null> {
        const { key_id, subject_id, purpose, wrapped_dek, kek_id } =
          userKeyInsertSchema.parse(key);
        const live = liveSubject(tenant_id, subject_id, guard);
        const sameTenant = eq(
          tenantGenerations.tenant_id,
          userSubjects.tenant_id,
        );

        let results: unknown[];
        try {
          // One statement checks the conditions and inserts, and the active key
          // is read back under the same conditions in the same atomic unit. The
          // primary key decides between competing candidates.
          results = await runAtomicWrites(db, [
            db
              .insert(userKeys)
              .select(
                db
                  .select({
                    tenant_id: userSubjects.tenant_id,
                    subject_id: userSubjects.subject_id,
                    purpose: sql<string>`${purpose}`.as("purpose"),
                    key_version: sql<number>`${FIRST_USER_KEY_VERSION}`.as(
                      "key_version",
                    ),
                    wrapped_dek: sql<string>`${wrapped_dek}`.as("wrapped_dek"),
                    kek_id: sql<string>`${kek_id}`.as("kek_id"),
                    created_at: sql<string>`${new Date().toISOString()}`.as(
                      "created_at",
                    ),
                    key_id: sql<string>`${key_id}`.as("key_id"),
                  })
                  .from(userSubjects)
                  .innerJoin(tenantGenerations, sameTenant)
                  .where(live),
              )
              .onConflictDoNothing({
                target: [
                  userKeys.tenant_id,
                  userKeys.subject_id,
                  userKeys.purpose,
                  userKeys.key_version,
                ],
              }),
            {
              rows: db
                .select({
                  key_id: userKeys.key_id,
                  subject_id: userKeys.subject_id,
                  purpose: userKeys.purpose,
                  key_version: userKeys.key_version,
                  wrapped_dek: userKeys.wrapped_dek,
                  kek_id: userKeys.kek_id,
                  created_at: userKeys.created_at,
                })
                .from(userKeys)
                .innerJoin(
                  userSubjects,
                  and(
                    eq(userSubjects.tenant_id, userKeys.tenant_id),
                    eq(userSubjects.subject_id, userKeys.subject_id),
                  ),
                )
                .innerJoin(tenantGenerations, sameTenant)
                .where(and(live, eq(userKeys.purpose, purpose)))
                .orderBy(desc(userKeys.key_version))
                .limit(1),
            },
          ]);
        } catch (error) {
          throw keyWriteError(error, wrapped_dek);
        }

        const [active] = rowsOf(results[1]);
        return active ? userKeySchema.parse(active) : null;
      },

      async get(tenant_id, subject_id, purpose, key_id) {
        const row = await db
          .select()
          .from(userKeys)
          .where(
            and(
              eq(userKeys.tenant_id, tenant_id),
              eq(userKeys.subject_id, subject_id),
              eq(userKeys.purpose, purpose),
              eq(userKeys.key_id, key_id),
              noUserTombstone(tenant_id, subject_id),
            ),
          )
          .get();
        return row ? userKeySchema.parse(row) : null;
      },
    },

    tombstones: {
      async record(tenant_id, tombstone) {
        const decision = tombstoneSchema.parse(tombstone);
        // No conflict target: the entity, the operation and the journal
        // position are each unique.
        const inserted = await db
          .insert(tombstones)
          .values({ tenant_id, ...decision })
          .onConflictDoNothing()
          .returning({ entity_id: tombstones.entity_id });
        if (inserted.length > 0) {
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
        const rows = steps.map((step) => ({
          tenant_id,
          ...erasureStepSchema.parse({
            operation_id,
            step,
            attempts: 0,
            next_attempt_at,
          }),
        }));
        for (let i = 0; i < rows.length; i += STEP_INSERT_CHUNK) {
          await db
            .insert(erasureSteps)
            .values(rows.slice(i, i + STEP_INSERT_CHUNK))
            .onConflictDoNothing();
        }
      },

      async list(tenant_id, operation_id) {
        const rows = await db
          .select()
          .from(erasureSteps)
          .where(
            and(
              eq(erasureSteps.tenant_id, tenant_id),
              eq(erasureSteps.operation_id, operation_id),
            ),
          )
          .orderBy(asc(erasureSteps.step));
        return rows.map(stepFromRow);
      },

      async listDue(tenant_id, { now, limit }) {
        const due = erasureStepSchema.shape.next_attempt_at.unwrap().parse(now);
        const rows = await db
          .select()
          .from(erasureSteps)
          .where(
            and(
              eq(erasureSteps.tenant_id, tenant_id),
              isNull(erasureSteps.done_at),
              lte(erasureSteps.next_attempt_at, due),
            ),
          )
          .orderBy(
            asc(erasureSteps.next_attempt_at),
            asc(erasureSteps.operation_id),
            asc(erasureSteps.step),
          )
          .limit(limit);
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
        const updated = await db
          .update(erasureSteps)
          .set({
            attempts: sql`${erasureSteps.attempts} + 1`,
            last_error_code,
            next_attempt_at,
          })
          .where(
            and(
              stepMatches(tenant_id, operation_id, step),
              isNull(erasureSteps.done_at),
            ),
          )
          .returning({ step: erasureSteps.step });
        return updated.length > 0;
      },

      async complete(tenant_id, operation_id, step, done_at) {
        const receipt = erasureStepSchema.parse({
          operation_id,
          step,
          attempts: 0,
          done_at,
        });
        await db
          .insert(erasureSteps)
          .values({ tenant_id, ...receipt })
          .onConflictDoUpdate({
            target: [
              erasureSteps.tenant_id,
              erasureSteps.operation_id,
              erasureSteps.step,
            ],
            set: {
              done_at: receipt.done_at,
              next_attempt_at: null,
              last_error_code: null,
            },
            setWhere: isNull(erasureSteps.done_at),
          });
        const stored = await db
          .select()
          .from(erasureSteps)
          .where(stepMatches(tenant_id, operation_id, step))
          .get();
        if (!stored) throw new Error("The erasure step was not stored");
        return stepFromRow(stored);
      },
    },
  };
}
