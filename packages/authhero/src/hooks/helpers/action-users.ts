import { Context } from "hono";
import {
  Connection,
  DataAdapters,
  LogTypes,
  Strategy,
  User,
  UserInsert,
  isUniqueViolation,
} from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../../types";
import { logMessage } from "../../helpers/logging";
import { isUniqueConstraintError } from "../../errors/is-unique-constraint-error";
import { buildFederatedUserId } from "../../helpers/federated-user-id";
import { isCustomNonLoginStrategy } from "../../strategies/custom-strategy";
import { normalizeEmail } from "../../utils/email";

/** Most `api.users.ensure` calls one action execution may make. */
export const MAX_ENSURED_USERS_PER_EXECUTION = 5;

const PROFILE_STRING_FIELDS = [
  "email",
  "phone_number",
  "name",
  "given_name",
  "family_name",
  "nickname",
  "picture",
] as const;

type ProfileStringField = (typeof PROFILE_STRING_FIELDS)[number];

type EnsureProfile = Partial<Record<ProfileStringField, string>> & {
  email_verified?: boolean;
};

type EnsureParams = {
  connection: string;
  id: string;
  profile: EnsureProfile;
  app_metadata?: Record<string, unknown>;
};

type ParseResult =
  | { ok: true; params: EnsureParams }
  | { ok: false; reason: string; connection?: string; id?: unknown };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEnsureParams(raw: unknown): ParseResult {
  if (!isRecord(raw)) return { ok: false, reason: "invalid_params" };

  const { connection, id, profile, app_metadata } = raw;
  if (typeof connection !== "string" || !connection) {
    return { ok: false, reason: "invalid_params" };
  }
  // The key is kept exactly as given: trimming would map " 42" and "42" to
  // the same user, and `setLinkedTo` is called with the caller's own string.
  if (typeof id !== "string" || !id.trim() || id.includes("|")) {
    return { ok: false, reason: "invalid_id", connection, id };
  }
  if (profile !== undefined && !isRecord(profile)) {
    return { ok: false, reason: "invalid_params", connection, id };
  }
  if (app_metadata !== undefined && !isRecord(app_metadata)) {
    return { ok: false, reason: "invalid_params", connection, id };
  }

  // Keep only known, non-blank profile fields. Anything else (user_id,
  // linked_to, provider, …) is silently dropped so an action can't use the
  // profile to rewrite identity columns.
  const cleanProfile: EnsureProfile = {};
  if (profile) {
    for (const field of PROFILE_STRING_FIELDS) {
      const value = profile[field];
      if (typeof value === "string" && value.trim()) {
        cleanProfile[field] =
          field === "email" ? normalizeEmail(value) : value.trim();
      }
    }
    if (typeof profile.email_verified === "boolean") {
      cleanProfile.email_verified = profile.email_verified;
    }
  }

  return {
    ok: true,
    params: {
      connection,
      id,
      profile: cleanProfile,
      app_metadata,
    },
  };
}

const CONNECTIONS_PAGE_SIZE = 100;
const MAX_CONNECTION_PAGES = 50;

/** Every connection on the tenant: `list` returns one page (50 by default). */
async function listAllConnections(
  data: DataAdapters,
  tenantId: string,
): Promise<Connection[]> {
  const all: Connection[] = [];
  for (let page = 0; page < MAX_CONNECTION_PAGES; page++) {
    const { connections } = await data.connections.list(tenantId, {
      page,
      per_page: CONNECTIONS_PAGE_SIZE,
      include_totals: false,
    });
    all.push(...connections);
    if (connections.length < CONNECTIONS_PAGE_SIZE) break;
  }
  return all;
}

/**
 * The `{provider}` prefix of the connection's user ids: its strategy, as for
 * every other connection. Connections with the legacy `external` strategy
 * use their name instead, since `external` says nothing about the system and
 * several connections share it. Setting such a connection's strategy to its
 * name therefore keeps its user ids.
 */
function actionUserProvider(connection: Connection): string {
  return connection.strategy === Strategy.EXTERNAL
    ? connection.name
    : connection.strategy;
}

type ActionUsersConnection =
  | { ok: true; connection: Connection; provider: string }
  | {
      ok: false;
      detail: "not_found" | "login_strategy";
      /** A connection whose name only differs in case. */
      similarConnection?: string;
    };

/**
 * Lazily loads the tenant's connections once per execution. Used to resolve
 * the connection `ensure` writes to and to tell whether a user is an anchor
 * (a primary in a custom connection nobody logs in with) without a lookup
 * per call.
 *
 * `envStrategies` is `env.STRATEGIES`: once a login handler is registered for
 * a strategy, its connections are login connections and no longer qualify.
 */
export function createExternalConnectionLookup(
  data: DataAdapters,
  tenantId: string,
  envStrategies?: Readonly<Record<string, unknown>>,
) {
  let pending: Promise<Connection[]> | null = null;
  const load = () => (pending ??= listAllConnections(data, tenantId));

  const acceptsActionUsers = (connection: Connection) =>
    isCustomNonLoginStrategy(actionUserProvider(connection), envStrategies);

  return {
    /** The connection named exactly `name`, if actions may create users in it. */
    getActionUsersConnection: async (
      name: string,
    ): Promise<ActionUsersConnection> => {
      const connections = await load();
      const named = connections.filter((c) => c.name === name);
      const connection = named.find(acceptsActionUsers);
      if (connection) {
        return {
          ok: true,
          connection,
          provider: actionUserProvider(connection),
        };
      }
      if (named.length > 0) return { ok: false, detail: "login_strategy" };
      return {
        ok: false,
        detail: "not_found",
        similarConnection: connections.find(
          (c) => c.name.toLowerCase() === name.toLowerCase(),
        )?.name,
      };
    },
    /**
     * True when `user` lives in one of the tenant's custom connections without
     * a login handler, whether an action or Custom Token Exchange created it.
     */
    isExternalUser: async (user: Pick<User, "connection" | "provider">) => {
      const connections = await load();
      return connections.some(
        (c) =>
          c.name === user.connection &&
          actionUserProvider(c) === user.provider &&
          acceptsActionUsers(c),
      );
    },
  };
}

export type ExternalConnectionLookup = ReturnType<
  typeof createExternalConnectionLookup
>;

/**
 * Builds the host implementation of `api.users.ensure` (issue #1802).
 *
 * The isolate only records the call; this runs when it is replayed. It
 * creates `<strategy>|<id>` if missing, otherwise merges the profile and
 * `app_metadata` into it. That is the id Custom Token Exchange gives the same
 * person, so both work on one user. Every refusal logs `FAILED_HOOK` and
 * writes nothing.
 *
 * Writes go through the transaction's adapters, which are undecorated: no
 * registration or update hooks, no built-in email linking (which would demote
 * a new anchor under an older same-email user), and no post-registration
 * webhook or outbox event — the user is a record, not a signup.
 */
export function createActionUsersApi(params: {
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>;
  data: DataAdapters;
  tenantId: string;
  triggerId: string;
  externalConnections: ExternalConnectionLookup;
}) {
  const { ctx, data, tenantId, triggerId, externalConnections } = params;
  const ensuredUserIds = new Set<string>();
  let calls = 0;

  const refuse = (
    reason: string,
    description: string,
    extra: Record<string, unknown> = {},
  ) => {
    logMessage(ctx, tenantId, {
      type: LogTypes.FAILED_HOOK,
      description,
      details: { trigger_id: triggerId, reason, ...extra },
    });
  };

  const ensure = async (raw: unknown): Promise<void> => {
    calls++;
    if (calls > MAX_ENSURED_USERS_PER_EXECUTION) {
      refuse(
        "too_many_users",
        `${triggerId} action called users.ensure more than ${MAX_ENSURED_USERS_PER_EXECUTION} times`,
      );
      return;
    }

    const parsed = parseEnsureParams(raw);
    if (!parsed.ok) {
      refuse(
        parsed.reason,
        `${triggerId} action passed invalid arguments to users.ensure`,
        { connection: parsed.connection },
      );
      return;
    }
    const {
      connection: connectionName,
      id,
      profile,
      app_metadata,
    } = parsed.params;

    const resolved =
      await externalConnections.getActionUsersConnection(connectionName);
    if (!resolved.ok) {
      const { detail, similarConnection } = resolved;
      const why =
        detail === "login_strategy"
          ? "which is a login connection"
          : similarConnection
            ? `which does not exist (did you mean ${similarConnection}?)`
            : "which does not exist";
      refuse(
        "connection_not_allowed",
        `${triggerId} action tried to ensure a user in connection ${connectionName}, ${why}`,
        {
          connection: connectionName,
          detail,
          ...(similarConnection
            ? { similar_connection: similarConnection }
            : {}),
        },
      );
      return;
    }

    const { provider } = resolved;
    const userId = buildFederatedUserId(
      { name: connectionName, strategy: provider },
      id,
    );

    /** False when the row disappeared between the read and the write. */
    const merge = async (
      users: DataAdapters["users"],
      existing: User,
    ): Promise<boolean> => {
      const updates: Partial<User> = { ...profile };
      // A verified flag belongs to an address. When the address changes and
      // the action doesn't vouch for the new one, it starts unverified.
      if (
        profile.email !== undefined &&
        profile.email !== existing.email &&
        profile.email_verified === undefined
      ) {
        updates.email_verified = false;
      }
      if (app_metadata) {
        updates.app_metadata = {
          ...(existing.app_metadata ?? {}),
          ...app_metadata,
        };
      }
      if (Object.keys(updates).length === 0) return true;
      return users.update(tenantId, userId, updates);
    };

    const upsert = () =>
      data.transaction(
        async (trx) => {
          const existing = await trx.users.get(tenantId, userId);
          // Connections can share a strategy, and with it the id prefix.
          if (
            existing &&
            (existing.connection !== connectionName ||
              existing.provider !== provider)
          ) {
            return "other_connection" as const;
          }
          // An update that matched no row (deleted in between) recreates it.
          if (existing && (await merge(trx.users, existing))) {
            return "updated" as const;
          }
          const now = new Date().toISOString();
          const insert: UserInsert = {
            ...profile,
            email_verified: profile.email_verified ?? false,
            user_id: userId,
            provider,
            connection: connectionName,
            is_social: false,
            app_metadata: app_metadata ?? {},
            user_metadata: {},
            // Never a signup: nothing should treat it as a pending registration.
            registration_completed_at: now,
          };
          await trx.users.rawCreate(tenantId, insert);
          return "created" as const;
        },
        { retryLockConflicts: true },
      );

    const isConflict = (err: unknown) =>
      isUniqueConstraintError(err) || isUniqueViolation(err);

    let outcome: Awaited<ReturnType<typeof upsert>>;
    try {
      // A concurrent ensure may create the row between our read and insert;
      // retry once, which then takes the merge branch.
      outcome = await upsert().catch((err) => {
        if (!isConflict(err)) throw err;
        return upsert();
      });
    } catch (err) {
      if (!isConflict(err)) throw err;
      // Not a race: emails are unique per provider, and another user of this
      // strategy has the address.
      refuse(
        "email_conflict",
        `${triggerId} action could not ensure user ${userId}: another ${provider} user already has the same email`,
        { connection: connectionName, user_id: userId },
      );
      return;
    }
    if (outcome === "other_connection") {
      refuse(
        "user_in_other_connection",
        `${triggerId} action could not ensure user ${userId}: it does not belong to connection ${connectionName}`,
        { connection: connectionName, user_id: userId },
      );
      return;
    }

    ensuredUserIds.add(userId);
    logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_HOOK,
      description: `${triggerId} action ${outcome} user ${userId}`,
      userId,
      details: {
        trigger_id: triggerId,
        operation: "users.ensure",
        outcome,
        connection: connectionName,
      },
    });
  };

  return {
    api: { users: { ensure } },
    /** user_ids that `ensure` created or updated during this execution. */
    ensuredUserIds,
  };
}
