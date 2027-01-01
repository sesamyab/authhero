import { User, Totals, UserInsert } from "../types";
import { AuditEventInsert } from "../types/AuditEvent";
import { ListParams } from "../types/ListParams";
import { CreateOptions } from "../types/ImportMetadata";

export interface ListUsersResponse extends Totals {
  users: User[];
}

/**
 * An outbox event to persist atomically with a business write. It carries a
 * caller-assigned `id` so the enqueuer can relay it (push it onto the request's
 * outbox-event list for delivery) without a return round-trip from the adapter.
 */
export type OutboxEventInsert = AuditEventInsert & { id: string };

/**
 * Options common to the event-emitting user writes. When `outboxEvents` are
 * supplied, the adapter MUST persist them in the same atomic unit as the
 * business write — a single `db.batch()` on D1, one transaction on
 * kysely/better-sqlite3 — so the business row and its event row commit together
 * or not at all (the defining guarantee of the transactional outbox pattern).
 */
export interface WriteOptions {
  outboxEvents?: OutboxEventInsert[];
}

/** What `getConnectionsByIds` reads about each user. */
export type UserConnection = Pick<User, "user_id" | "connection">;

export interface UserDataAdapter {
  get(tenant_id: string, id: string): Promise<User | null>;
  /**
   * The connection of each of the tenant's users among `ids`, linked
   * (secondary) users included. Ids that are not users are left out, and the
   * result has no particular order. Any number of ids can be passed: the
   * adapter splits them into as many queries as its backend needs.
   *
   * Optional. Callers MUST fall back to `get` per id when it is absent.
   */
  getConnectionsByIds?(
    tenantId: string,
    ids: string[],
  ): Promise<UserConnection[]>;
  create(
    tenantId: string,
    user: UserInsert,
    options?: CreateOptions,
  ): Promise<User>;
  /**
   * Create a user without invoking any decorator-level hooks (pre/post
   * registration hooks, linking, webhooks, etc.). Intended to be called from
   * inside a registration pipeline that owns hook orchestration and transaction
   * boundaries itself. The DB-level behavior is identical to `create`.
   *
   * Pass `options.outboxEvents` to persist post-registration outbox events in
   * the same atomic unit as the user row.
   */
  rawCreate(
    tenantId: string,
    user: UserInsert,
    options?: WriteOptions,
  ): Promise<User>;
  /**
   * Insert many users in as few round-trips as the backend allows.
   *
   * Optional. Callers MUST fall back to looping `create` when it is absent —
   * this exists to make bulk paths (the users-import job) fast, not to add a
   * second way of writing a user that every backend has to implement.
   *
   * Unlike `create` this is deliberately narrow: it writes the users row and,
   * where `user.password` is set, the companion password row. It does NOT
   * handle identities, activity counters or outbox events, because no bulk
   * caller needs them and supporting them would make the batch no cheaper than
   * the loop it replaces. Pass a user carrying those and the implementation is
   * free to reject the batch.
   *
   * Returns the created users in input order. On a uniqueness violation the
   * whole batch is rejected — the caller is expected to have de-duplicated and
   * probed first, and to retry row-by-row to attribute the failure.
   */
  createMany?(
    tenantId: string,
    users: UserInsert[],
    options?: WriteOptions,
  ): Promise<User[]>;
  remove(
    tenantId: string,
    id: string,
    options?: WriteOptions,
  ): Promise<boolean>;
  list(tenantId: string, params?: ListParams): Promise<ListUsersResponse>;
  /**
   * Update a user. Fields that are left out keep their value.
   *
   * `user_id`, `tenant_id` and `created_at` never change, and an implementation
   * MUST ignore them when they are passed. Passwords, roles and sessions refer
   * to the user by these ids.
   */
  update(
    tenantId: string,
    id: string,
    user: Partial<User>,
    options?: WriteOptions,
  ): Promise<boolean>;
  unlink(
    tenantId: string,
    id: string,
    provider: string,
    linked_user_id: string,
  ): Promise<boolean>;
}
