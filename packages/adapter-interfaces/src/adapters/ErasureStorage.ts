import {
  ErasureStep,
  TenantGeneration,
  Tombstone,
  TombstoneKind,
  UserKey,
  UserKeyInsert,
  UserSubject,
} from "../types/ErasureStorage";

/**
 * What a caller was approved under. A protected write repeats these in its own
 * SQL, so it does nothing if the account or the tenant has moved on.
 */
export interface SubjectGuard {
  auth_generation: number;
  traffic_generation: number;
}

export interface TenantGenerationStore {
  /** Null until a generation is installed: the tenant is closed. */
  get(tenant_id: string): Promise<TenantGeneration | null>;
  /**
   * Install a generation and resolve with the one now stored. It never goes
   * down, so a late call with an older value changes nothing.
   */
  install(
    tenant_id: string,
    traffic_generation: number,
  ): Promise<TenantGeneration>;
}

export interface UserSubjectStore {
  /**
   * Give a user a random subject id. Idempotent: a user that already has a
   * subject keeps it, also when two calls compete.
   */
  register(tenant_id: string, user_id: string): Promise<UserSubject>;
  get(tenant_id: string, subject_id: string): Promise<UserSubject | null>;
  getByUserId(tenant_id: string, user_id: string): Promise<UserSubject | null>;
  /**
   * Raise the auth generation by one, or to `at_least` if that is higher, and the
   * link revision by one. Resolves with the subject as it is afterwards, or null
   * if there is none. From then on a protected write that was approved under a
   * lower generation changes nothing, however late it comes. Calling it again
   * only raises them further, so a lost answer is no problem. Throws, and changes
   * nothing, if `at_least` is above 2^52.
   */
  raiseGenerations(
    tenant_id: string,
    subject_id: string,
    at_least: number,
  ): Promise<UserSubject | null>;
}

/**
 * Data keys per subject and purpose, only ever wrapped. Do not cache, log or
 * export what this returns. The highest version is the active one; the others
 * are for opening what was sealed with them.
 */
export interface UserKeyStore {
  /**
   * Store the first key for a purpose as `FIRST_USER_KEY_VERSION`, unless it has
   * one, and resolve with the active key. Competing callers all get the same key, so a caller must seal
   * with the returned key and discard its own candidate. Resolves null, storing
   * nothing, unless the subject is active, both generations match and there is
   * no tombstone.
   */
  insertFirst(
    tenant_id: string,
    key: UserKeyInsert,
    guard: SubjectGuard,
  ): Promise<UserKey | null>;
  /**
   * Exactly the given key. Resolves null when it is missing or the subject
   * has a tombstone, and never creates a key. Whether the caller may use the
   * key is not decided here.
   */
  get(
    tenant_id: string,
    subject_id: string,
    purpose: string,
    key_id: string,
  ): Promise<UserKey | null>;
}

export type RecordTombstoneResult =
  | { outcome: "recorded" | "already_recorded"; tombstone: Tombstone }
  /**
   * The entity, the operation or the journal position belongs to another
   * decision. Nothing was written.
   */
  | { outcome: "conflict" };

/** Permanent: there is deliberately no way to change or remove a tombstone. */
export interface TombstoneStore {
  /** Idempotent, so the journal can be replayed. */
  record(
    tenant_id: string,
    tombstone: Tombstone,
  ): Promise<RecordTombstoneResult>;
  get(
    tenant_id: string,
    kind: TombstoneKind,
    entity_id: string,
  ): Promise<Tombstone | null>;
}

export interface ErasureStepStore {
  /** Queue steps. One that exists, done or not, is left as it is. */
  schedule(
    tenant_id: string,
    operation_id: string,
    steps: string[],
    next_attempt_at: string,
  ): Promise<void>;
  /** Ordered by step. */
  list(tenant_id: string, operation_id: string): Promise<ErasureStep[]>;
  /** Steps that are not done and due at `now`, longest waiting first. */
  listDue(
    tenant_id: string,
    params: { now: string; limit: number },
  ): Promise<ErasureStep[]>;
  /** Count a failed attempt. Resolves false when the step is done or unknown. */
  recordFailure(
    tenant_id: string,
    operation_id: string,
    step: string,
    failure: { error_code: string; next_attempt_at: string },
  ): Promise<boolean>;
  /**
   * Write the receipt and resolve with the stored one. Idempotent: the first
   * `done_at` stays.
   */
  complete(
    tenant_id: string,
    operation_id: string,
    step: string,
    done_at: string,
  ): Promise<ErasureStep>;
}

/**
 * Storage for wrapped per-user data keys and permanent erasure, in the database
 * that holds the tenant's users: its own, or one it shares with other tenants.
 *
 * Timestamps have the form of `Date.toISOString()`; others are refused.
 *
 * It is deliberately not a member of `DataAdapters`. Everything there passes
 * through generic wrappers (caching, deduplication, timing) and is within reach
 * of the Management API and the tenant export, and none of those may see these
 * rows. A host that wants the storage creates it explicitly; without it AuthHero
 * behaves as before.
 *
 * Implemented by `@authhero/drizzle` for D1 and by `@authhero/kysely-adapter` for
 * MySQL, both as `createErasureStorage`. The DynamoDB adapter does not support it
 * and has no tables for it.
 */
export interface ErasureStorage {
  tenantGenerations: TenantGenerationStore;
  subjects: UserSubjectStore;
  keys: UserKeyStore;
  tombstones: TombstoneStore;
  steps: ErasureStepStore;
}
