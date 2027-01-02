import {
  eq,
  and,
  count as countFn,
  asc,
  desc,
  getTableColumns,
  inArray,
  isNull,
  sql,
} from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { nanoid } from "nanoid";
import { HTTPException } from "hono/http-exception";
import type {
  User,
  ListParams,
  WriteOptions,
  UserConnection,
} from "@authhero/adapter-interfaces";
import {
  isUniqueViolation,
  parseUserId,
  splitPrimariesOnly,
} from "@authhero/adapter-interfaces";
import {
  users,
  userActivity,
  passwords,
  authenticationMethods,
  codes,
  grants,
  loginSessions,
  refreshTokens,
  scimExternalIds,
  sessions,
  userGroups,
  userOrganizations,
  userPermissions,
  userRoles,
} from "../schema/sqlite";
import { ID_LIST_CHUNK, chunk } from "../helpers/bound-parameters";
import { removeNullProperties, parseJsonIfString } from "../helpers/transform";
import {
  buildLuceneFilter,
  sanitizeLuceneQuery,
  coalescedExpr,
  isCoalescedNumericColumn,
  type CoalescedNumericColumn,
} from "../helpers/filter";
import {
  isKeysetRequest,
  keysetTake,
  keysetCondition,
  keysetOrderBy,
  sliceWithNext,
  type KeysetColumns,
} from "../helpers/paginate";
import { createUserActivityAdapter } from "./userActivity";
import type { DrizzleDb } from "./types";
import { runAtomic, type AtomicStatementList } from "./atomic";
import { buildOutboxInsert } from "./outbox";

// Everything that is stored for a user by its id. Listed in full, since most
// of these tables have no foreign key to users to cascade through. Left out on
// purpose: logs, and the references that say who made something
// (clients.owner_user_id, client_registration_tokens.created_by).
const USER_TABLES = [
  refreshTokens,
  sessions,
  loginSessions,
  codes,
  grants,
  authenticationMethods,
  passwords,
  userGroups,
  userOrganizations,
  userPermissions,
  userRoles,
  scimExternalIds,
  userActivity,
] as const;

/**
 * Map companion outbox events (issue #1057) to their insert statements so they
 * can be appended to a user-write `runAtomic` batch — the event row then lands
 * in the same `db.batch()` (D1) / transaction (better-sqlite3) as the business
 * row.
 */
function outboxInserts(
  db: DrizzleDb,
  tenantId: string,
  options?: WriteOptions,
) {
  // Scope the outbox row to the operation's tenant, not `event.tenant_id`, so a
  // companion event can never drift into a different tenant than the user write
  // it commits with. Mirrors the kysely adapter.
  return (options?.outboxEvents ?? []).map((event) =>
    buildOutboxInsert(db, event.id, tenantId, event),
  );
}

// Fields users.list() accepts in `q`. Excludes `tenant_id` so a clause like
// `q=tenant_id:other` cannot reach arbitrary columns. Mirrors the kysely
// adapter so both backends behave identically.
const ALLOWED_Q_FIELDS = [
  "user_id",
  "email",
  "email_verified",
  "username",
  "phone_number",
  "phone_verified",
  "name",
  "given_name",
  "family_name",
  "nickname",
  "picture",
  "locale",
  "linked_to",
  "provider",
  "connection",
  "is_social",
  "last_ip",
  "last_login",
  "login_count",
  "created_at",
  "updated_at",
];

// buildLuceneFilter routes bare-string tokens through this list (LIKE search).
const SEARCHABLE_COLUMNS = ["email", "name", "phone_number", "user_id"];

// Activity counters live in the joined user_activity table (issue #1003);
// everything else resolves against users. This map feeds buildLuceneFilter
// and sorting so each public field hits the right table's column.
const ACTIVITY_FIELDS = new Set(["last_login", "last_ip", "login_count"]);

const USER_COLUMNS: Record<string, AnySQLiteColumn> = getTableColumns(users);
const ACTIVITY_COLUMNS: Record<string, AnySQLiteColumn> =
  getTableColumns(userActivity);

const FILTER_COLUMNS: Record<
  string,
  AnySQLiteColumn | CoalescedNumericColumn | undefined
> = Object.fromEntries(
  ALLOWED_Q_FIELDS.map((field) => [
    field,
    field === "login_count"
      ? // list/get present a missing activity row as login_count 0, so
        // filters and sorts must treat NULL as 0 too — otherwise
        // `q=login_count:0` would skip users who never logged in.
        ({
          coalesce: userActivity.login_count,
          defaultValue: 0,
        } satisfies CoalescedNumericColumn)
      : ACTIVITY_FIELDS.has(field)
        ? ACTIVITY_COLUMNS[field]
        : USER_COLUMNS[field],
  ]),
);

// Join predicate reused by get/list; user_activity is 1:1 with users (PK is
// tenant_id+user_id) so a LEFT JOIN never fans out rows. A missing row means
// the user never logged in.
function activityJoin() {
  return and(
    eq(userActivity.tenant_id, users.tenant_id),
    eq(userActivity.user_id, users.user_id),
  );
}

// Merge a joined row back into the flat user shape sqlToUser expects.
function withActivity<T extends Record<string, unknown>>(
  userRow: T,
  activityRow: {
    last_login: string | null;
    last_ip: string | null;
    login_count: number;
  } | null,
) {
  return {
    ...userRow,
    last_login: activityRow?.last_login,
    last_ip: activityRow?.last_ip,
    login_count: activityRow?.login_count ?? 0,
  };
}

/**
 * `profileData` is a JSON string. Rows written before it was stored as given
 * hold it JSON-encoded a second time; those are unwrapped here.
 */
function storedProfileData(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "string" ? parsed : value;
  } catch {
    return value;
  }
}

/** The column value for a `profileData` that is given as a string. */
function profileDataColumn(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function userToIdentity(sqlUser: any, isPrimary: boolean) {
  const identity: any = {
    connection: sqlUser.connection,
    provider: sqlUser.provider,
    // Auth0 reports the bare id here, without its `provider|` prefix, and
    // `unlink` takes it back in that shape — reporting the full identifier
    // makes the round-trip look up `provider|provider|id` and silently unlink
    // nothing.
    user_id: parseUserId(sqlUser.user_id).id,
    isSocial: !!sqlUser.is_social,
  };

  if (isPrimary) {
    identity.isPrimary = true;
  } else {
    identity.profileData = {
      email: sqlUser.email,
      email_verified: !!sqlUser.email_verified,
      ...parseJsonIfString(storedProfileData(sqlUser.profileData), {}),
    };
  }

  return identity;
}

function sqlToUser(sqlUser: any, linkedUsers: any[] = []): User {
  const {
    tenant_id: _,
    app_metadata,
    user_metadata,
    address,
    email_verified,
    phone_verified,
    is_social,
    blocked,
    profileData,
    ...rest
  } = sqlUser;

  const primaryIdentity = userToIdentity(sqlUser, true);
  const linkedIdentities = linkedUsers.map((u) => userToIdentity(u, false));

  return removeNullProperties({
    ...rest,
    email: sqlUser.email || "",
    email_verified: !!email_verified,
    phone_verified: phone_verified != null ? !!phone_verified : undefined,
    is_social: !!is_social,
    blocked: blocked != null ? !!blocked : undefined,
    app_metadata: parseJsonIfString(app_metadata, {}),
    user_metadata: parseJsonIfString(user_metadata, {}),
    address: parseJsonIfString(address),
    profileData: storedProfileData(profileData),
    identities: [primaryIdentity, ...linkedIdentities],
  });
}

// A `q` that is only a lookup of the users linked to one user.
const LINKED_TO_ONLY = /^linked_to:"(?:[^"\\]|\\.)*"$/;

/**
 * The tenant condition of a lookup by `linked_to`. With a plain comparison
 * SQLite picks an index that starts with the tenant, and reads all of its
 * users. The `+` rules that out, which leaves the index on `linked_to`.
 */
function tenantOfLinked(tenant_id: string) {
  return sql`+${users.tenant_id} = ${tenant_id}`;
}

export function createUsersAdapter(db: DrizzleDb) {
  const createImpl = async (
    tenant_id: string,
    params: any,
    options?: WriteOptions,
  ): Promise<User> => {
    const now = new Date().toISOString();

    const sqlData: any = {
      user_id: params.user_id,
      tenant_id,
      email: params.email,
      given_name: params.given_name,
      family_name: params.family_name,
      nickname: params.nickname,
      name: params.name,
      picture: params.picture,
      tags: params.tags,
      phone_number: params.phone_number,
      phone_verified: params.phone_verified ?? false,
      username: params.username,
      linked_to: params.linked_to,
      provider: params.provider,
      connection: params.connection,
      email_verified: params.email_verified ?? false,
      is_social: params.is_social ?? false,
      blocked: params.blocked ?? false,
      app_metadata: JSON.stringify(params.app_metadata || {}),
      user_metadata: JSON.stringify(params.user_metadata || {}),
      address: params.address ? JSON.stringify(params.address) : undefined,
      profileData: params.profileData
        ? profileDataColumn(params.profileData)
        : undefined,
      locale: params.locale,
      middle_name: params.middle_name,
      preferred_username: params.preferred_username,
      profile: params.profile,
      website: params.website,
      gender: params.gender,
      birthdate: params.birthdate,
      zoneinfo: params.zoneinfo,
      created_at: params.created_at || now,
      updated_at: params.updated_at || now,
    };

    const passwordId = params.password ? nanoid() : undefined;

    // Callers that record a login at creation time (e.g. lazy Auth0
    // migration, social sign-up) pass activity fields — those live in
    // user_activity (issue #1003), not on the users row.
    const hasActivity =
      params.last_login !== undefined ||
      params.last_ip !== undefined ||
      params.login_count !== undefined;

    try {
      // Insert the user and its activity/password rows atomically so all
      // succeed or all roll back. runAtomic uses db.batch() on D1 and
      // BEGIN/COMMIT on better-sqlite3.
      const statements: AtomicStatementList = [
        db.insert(users).values(sqlData),
      ];
      if (hasActivity) {
        statements.push(
          db.insert(userActivity).values({
            tenant_id,
            user_id: params.user_id,
            last_login: params.last_login,
            last_ip: params.last_ip,
            login_count: params.login_count ?? 0,
          }),
        );
      }
      if (params.password && passwordId) {
        statements.push(
          db.insert(passwords).values({
            id: passwordId,
            tenant_id,
            user_id: params.user_id,
            password: params.password.hash || params.password,
            algorithm: params.password.algorithm || "bcrypt",
            is_current: 1,
            created_at: now,
            updated_at: now,
          }),
        );
      }

      // Companion outbox events (issue #1057): the event row commits in the
      // same atomic unit as the user, so a crash between the two can never
      // leave the user without its post-registration event (or vice versa).
      for (const stmt of outboxInserts(db, tenant_id, options)) {
        statements.push(stmt);
      }

      if (statements.length > 1) {
        await runAtomic(db, statements);
      } else {
        await db.insert(users).values(sqlData);
      }
    } catch (error: any) {
      if (isUniqueViolation(error)) {
        throw new HTTPException(409, { message: "User already exists" });
      }
      console.error("User upsert failed:", error?.code, error?.message);
      throw new HTTPException(500, {
        message: "Internal server error",
      });
    }

    return sqlToUser({
      ...sqlData,
      last_login: params.last_login,
      last_ip: params.last_ip,
      login_count: params.login_count ?? 0,
    });
  };

  return {
    create: createImpl,
    rawCreate: createImpl,

    async get(tenant_id: string, user_id: string): Promise<User | null> {
      const result = await db
        .select()
        .from(users)
        .leftJoin(userActivity, activityJoin())
        .where(and(eq(users.tenant_id, tenant_id), eq(users.user_id, user_id)))
        .get();

      if (!result) return null;

      // Fetch linked users
      const linked = await db
        .select()
        .from(users)
        .where(and(tenantOfLinked(tenant_id), eq(users.linked_to, user_id)))
        .all();

      return sqlToUser(
        withActivity(result.users, result.user_activity),
        linked,
      );
    },

    async getConnectionsByIds(
      tenantId: string,
      ids: string[],
    ): Promise<UserConnection[]> {
      const unique = [...new Set(ids)];
      const found: UserConnection[] = [];
      for (const part of chunk(unique, ID_LIST_CHUNK)) {
        const rows = await db
          .select({ user_id: users.user_id, connection: users.connection })
          .from(users)
          .where(
            and(eq(users.tenant_id, tenantId), inArray(users.user_id, part)),
          )
          .all();
        for (const row of rows) {
          found.push({
            user_id: row.user_id,
            connection: row.connection ?? "",
          });
        }
      }
      return found;
    },

    async update(
      tenant_id: string,
      user_id: string,
      params: Partial<User>,
      options?: WriteOptions,
    ): Promise<boolean> {
      const updateData: any = {
        updated_at: new Date().toISOString(),
      };

      // Simple fields
      const simpleFields = [
        "email",
        "given_name",
        "family_name",
        "nickname",
        "name",
        "picture",
        "tags",
        "phone_number",
        "username",
        "linked_to",
        "provider",
        "connection",
        "locale",
        "middle_name",
        "preferred_username",
        "profile",
        "website",
        "gender",
        "birthdate",
        "zoneinfo",
      ];
      for (const field of simpleFields) {
        if ((params as any)[field] !== undefined) {
          updateData[field] = (params as any)[field];
        }
      }

      // Boolean fields
      if (params.email_verified !== undefined)
        updateData.email_verified = params.email_verified;
      if (params.phone_verified !== undefined)
        updateData.phone_verified = params.phone_verified;
      if (params.is_social !== undefined)
        updateData.is_social = params.is_social;
      if (params.blocked !== undefined) updateData.blocked = params.blocked;

      // JSON fields
      if (params.app_metadata !== undefined)
        updateData.app_metadata = JSON.stringify(params.app_metadata);
      if (params.user_metadata !== undefined)
        updateData.user_metadata = JSON.stringify(params.user_metadata);
      if ((params as any).address !== undefined)
        updateData.address = JSON.stringify((params as any).address);
      if (params.profileData !== undefined)
        updateData.profileData = profileDataColumn(params.profileData);

      const updateStmt = db
        .update(users)
        .set(updateData)
        .where(and(eq(users.tenant_id, tenant_id), eq(users.user_id, user_id)))
        .returning();

      // With companion outbox events (issue #1057), commit the update and the
      // event rows in a single atomic unit. Without events, keep the plain
      // single-statement path.
      const companions = outboxInserts(db, tenant_id, options);
      let updatedRows: unknown[];
      if (companions.length > 0) {
        const statements: AtomicStatementList = [updateStmt, ...companions];
        const batchResults = await runAtomic(db, statements);
        updatedRows = batchResults[0] as unknown[];
      } else {
        updatedRows = await updateStmt;
      }

      if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
        return false;
      }

      // Activity counters live in user_activity (issue #1003). Route them
      // there so callers that still pass them keep working — but only after
      // the users update confirmed the row exists, so a missing user never
      // gains an orphaned activity row.
      if (
        params.last_login !== undefined ||
        params.last_ip !== undefined ||
        params.login_count !== undefined
      ) {
        await createUserActivityAdapter(db).upsert(tenant_id, user_id, {
          last_login: params.last_login,
          last_ip: params.last_ip,
          login_count: params.login_count,
        });
      }

      return true;
    },

    async list(tenant_id: string, params?: ListParams) {
      const {
        page = 0,
        per_page = 50,
        include_totals = false,
        sort,
        q,
      } = params || {};

      const conditions = [
        q !== undefined && LINKED_TO_ONLY.test(q)
          ? tenantOfLinked(tenant_id)
          : eq(users.tenant_id, tenant_id),
      ];

      // Checkpoint walks enumerate primary users only, as in the kysely
      // adapter. The offset listing returns linked users as rows of their own:
      // the login lookups have to find them, and callers that want primaries
      // ask for `-_exists_:linked_to`.
      //
      // That clause is taken out of the query and applied here, because it
      // holds for the whole query, also when the rest of it contains `OR`.
      const { primariesOnly, rest: filterQuery } = splitPrimariesOnly(q ?? "");
      if (primariesOnly || isKeysetRequest(params)) {
        conditions.push(isNull(users.linked_to));
      }

      if (filterQuery) {
        // Sanitize first so only whitelisted fields reach buildLuceneFilter;
        // otherwise a clause like `q=tenant_id:other` would emit SQL against
        // arbitrary columns.
        const sanitized = sanitizeLuceneQuery(filterQuery, ALLOWED_Q_FIELDS);
        if (sanitized) {
          const filter = buildLuceneFilter(
            FILTER_COLUMNS,
            sanitized,
            SEARCHABLE_COLUMNS,
          );
          if (filter) conditions.push(filter);
        }
      }

      const whereClause = and(...conditions);

      // Fetch each primary user's linked accounts and fold them into
      // identities. Shared by the offset and keyset branches.
      const hydrateLinked = async <T extends { user_id: string }>(
        results: T[],
      ): Promise<User[]> => {
        const primaryIds = results.map((r) => r.user_id);

        const allLinked: (typeof users.$inferSelect)[] = [];
        for (const ids of chunk(primaryIds, ID_LIST_CHUNK)) {
          const linked = await db
            .select()
            .from(users)
            .where(
              and(tenantOfLinked(tenant_id), inArray(users.linked_to, ids)),
            );
          for (const user of linked) allLinked.push(user);
        }

        return results.map((row) => {
          const linked = allLinked.filter((u) => u.linked_to === row.user_id);
          return sqlToUser(row, linked);
        });
      };

      // Keyset (checkpoint) pagination: from/take. Auth0 does not offer
      // checkpoint on /users at all (offset there is capped at 1000 results);
      // this is a deliberate superset so full-tenant walks don't need export
      // jobs. `q` stays in effect inside cursor walks. Only created_at is
      // keyset-sortable (asc/desc); user_id is the unique tiebreaker.
      if (isKeysetRequest(params)) {
        if (sort?.sort_by && sort.sort_by !== "created_at") {
          throw new HTTPException(400, {
            message: `Sorting by ${sort.sort_by} is not supported with checkpoint pagination (from/take); only created_at is`,
          });
        }
        const sortOrder: "asc" | "desc" =
          sort?.sort_order === "asc" ? "asc" : "desc";
        const cols: KeysetColumns = {
          sortColumn: users.created_at,
          idColumn: users.user_id,
          sortOrder,
          sortKey: `created_at:${sortOrder}`,
        };
        const take = keysetTake(params);
        const cursorCondition = keysetCondition(params, cols);

        const joined = await db
          .select()
          .from(users)
          .leftJoin(userActivity, activityJoin())
          .where(
            cursorCondition ? and(whereClause, cursorCondition) : whereClause,
          )
          .orderBy(...keysetOrderBy(cols))
          .limit(take + 1);

        const { rows, next } = sliceWithNext(
          joined.map((row) => withActivity(row.users, row.user_activity)),
          take,
          "created_at",
          "user_id",
          cols.sortKey,
        );
        const mapped = await hydrateLinked(rows);

        return {
          users: mapped,
          start: 0,
          limit: take,
          length: mapped.length,
          next,
        };
      }

      let query = db
        .select()
        .from(users)
        .leftJoin(userActivity, activityJoin())
        .where(whereClause)
        .$dynamic();

      if (sort?.sort_by) {
        const col = FILTER_COLUMNS[sort.sort_by];
        if (col) {
          const expr = isCoalescedNumericColumn(col) ? coalescedExpr(col) : col;
          query = query.orderBy(
            sort.sort_order === "desc" ? desc(expr) : asc(expr),
          );
        }
      }

      // The count repeats the (potentially expensive) filter with no LIMIT, so
      // run it alongside the page rather than after it. The where clause may
      // reference joined user_activity columns, so the count query needs the
      // same join (1:1, so counts are unaffected).
      const [joinedResults, countRows] = await Promise.all([
        query.offset(page * per_page).limit(per_page),
        include_totals
          ? db
              .select({ count: countFn() })
              .from(users)
              .leftJoin(userActivity, activityJoin())
              .where(whereClause)
          : undefined,
      ]);

      const results = joinedResults.map((row) =>
        withActivity(row.users, row.user_activity),
      );

      const mapped = await hydrateLinked(results);

      if (!countRows) {
        return { users: mapped };
      }

      const [countResult] = countRows;

      return {
        users: mapped,
        start: page * per_page,
        limit: per_page,
        length: Number(countResult?.count ?? 0),
      };
    },

    async remove(
      tenant_id: string,
      user_id: string,
      options?: WriteOptions,
    ): Promise<boolean> {
      // Whether the primary user exists gates the companion outbox insert
      // (see below). The read can sit outside the atomic unit: it mutates
      // nothing.
      const [primary] = await db
        .select({ user_id: users.user_id })
        .from(users)
        .where(and(eq(users.tenant_id, tenant_id), eq(users.user_id, user_id)))
        .limit(1);

      const linkedToUser = and(
        tenantOfLinked(tenant_id),
        eq(users.linked_to, user_id),
      );
      // The user and the accounts linked to it, each found by its own index:
      // an `or` of the two reads all of the tenant's users as well. A subquery
      // and not a list of ids: it is evaluated inside the atomic unit, and any
      // number of linked accounts stays within D1's parameter limit.
      const accountIds = sql`(
        select ${user_id} union all
        select ${users.user_id} from ${users} where ${linkedToUser}
      )`;

      // Everything stored for the accounts goes atomically with them, and
      // before them, since the subquery reads the users. runAtomic uses
      // db.batch() on D1 and BEGIN/COMMIT on better-sqlite3.
      const [firstTable, ...otherTables] = USER_TABLES;
      const deleteFrom = (table: (typeof USER_TABLES)[number]) =>
        db
          .delete(table)
          .where(
            and(
              eq(table.tenant_id, tenant_id),
              inArray(table.user_id, accountIds),
            ),
          );
      const statements: AtomicStatementList = [
        deleteFrom(firstTable),
        ...otherTables.map(deleteFrom),
        // Delete linked users
        db.delete(users).where(linkedToUser),
        // Delete primary user
        db
          .delete(users)
          .where(
            and(eq(users.tenant_id, tenant_id), eq(users.user_id, user_id)),
          )
          .returning(),
      ];

      // The primary-user delete carries `.returning()` and its result tells us
      // whether a row existed. Capture its index before appending any companion
      // outbox inserts (issue #1057) so the detection stays correct.
      const primaryDeleteIndex = statements.length - 1;

      // Only emit the companion event when the primary user actually exists, so
      // a delete of a non-existent user can't persist an orphaned
      // `hook.post-user-deletion` event. We gate on the pre-batch existence read
      // rather than the primary delete's `returning()` result because on D1 the
      // atomic unit is `db.batch()` — every statement is submitted before any
      // result is known, so the insert can't be added conditionally mid-batch.
      // Gating here keeps the event and the delete in the same atomic unit.
      if (primary) {
        for (const stmt of outboxInserts(db, tenant_id, options)) {
          statements.push(stmt);
        }
      }

      const results = await runAtomic(db, statements);

      const primaryDeleteResult = results[primaryDeleteIndex];
      return (
        Array.isArray(primaryDeleteResult) && primaryDeleteResult.length > 0
      );
    },

    async unlink(
      tenant_id: string,
      user_id: string,
      provider: string,
      linked_user_id: string,
    ): Promise<boolean> {
      const linkedUserId = `${provider}|${linked_user_id}`;
      const results = await db
        .update(users)
        .set({ linked_to: null })
        .where(
          and(
            eq(users.tenant_id, tenant_id),
            eq(users.user_id, linkedUserId),
            eq(users.linked_to, user_id),
          ),
        )
        .returning();

      return results.length > 0;
    },
  };
}
