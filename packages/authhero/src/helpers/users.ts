import {
  Address,
  ConnectionSelfService,
  LogTypes,
  User,
  UserDataAdapter,
  escapeLuceneValue,
} from "@authhero/adapter-interfaces";
import { isUntrustedSelfServiceEmail } from "./self-service-connections";
import { EnrichedClient } from "./client";
import { Context } from "hono";
import { Bindings, Variables } from "../types";
import { providerUserId, userIdGenerate } from "../utils/user-id";
import {
  legacyFederatedUserId,
  matchesWithinConnection,
} from "./federated-user-id";
import { isUsernamePasswordProvider } from "../utils/username-password-provider";
import { JSONHTTPException } from "../errors/json-http-exception";
import { logMessage } from "./logging";
import { isSameIdentifier, normalizeEmail } from "../utils/email";
import {
  IdentityConflictError,
  findFederatedUser,
  rememberFederatedUser,
} from "./provisioning/identity";
import {
  DatabaseConnectionScope,
  compareByConnectionScope,
  isUserInConnectionScope,
  resolveDatabaseConnectionScope,
} from "./database-connection-scope";

/**
 * One page of the primary users with `email`. Linked users are left out in the
 * query, so they don't take up places on the page.
 */
export async function getUsersByEmail(
  userAdapter: UserDataAdapter,
  tenantId: string,
  email: string,
): Promise<User[]> {
  const response = await userAdapter.list(tenantId, {
    page: 0,
    per_page: 10,
    include_totals: false,
    q: `-_exists_:linked_to email:${escapeLuceneValue(email)}`,
  });

  return response.users;
}

/**
 * Every user sharing `email`, across all pages.
 *
 * {@link getUsersByEmail} returns a single ten-row page, which is fine for the
 * Auth0-shaped `/users-by-email` endpoint but not for a uniqueness check:
 * {@link findEmailConflict} *filters* candidates by connection and cluster, so a
 * truncated page can hide the one row that genuinely conflicts and let a
 * duplicate through. An address legitimately spans many rows (one per provider
 * in a linked cluster), so ten is well within reach. Mirrors the pagination loop
 * in `resolveLinkCandidates`.
 */
export async function getAllUsersByEmail(
  userAdapter: UserDataAdapter,
  tenantId: string,
  email: string,
): Promise<User[]> {
  return listAllUsers(
    userAdapter,
    tenantId,
    `email:${escapeLuceneValue(email)}`,
  );
}

/**
 * Every user sharing `username`, across all pages. The username counterpart
 * of {@link getAllUsersByEmail}, for the same uniqueness checks.
 */
export async function getAllUsersByUsername(
  userAdapter: UserDataAdapter,
  tenantId: string,
  username: string,
): Promise<User[]> {
  return listAllUsers(
    userAdapter,
    tenantId,
    `username:${escapeLuceneValue(username)}`,
  );
}

/** Every user of the sms connection with `phoneNumber`, across all pages. */
export async function getUsersByPhoneNumber(
  userAdapter: UserDataAdapter,
  tenantId: string,
  phoneNumber: string,
): Promise<User[]> {
  return listAllUsers(
    userAdapter,
    tenantId,
    `phone_number:${escapeLuceneValue(phoneNumber)} provider:sms`,
  );
}

async function listAllUsers(
  userAdapter: UserDataAdapter,
  tenantId: string,
  q: string,
): Promise<User[]> {
  const pageSize = 100;
  const users: User[] = [];
  let page = 0;

  while (true) {
    const response = await userAdapter.list(tenantId, {
      page,
      per_page: pageSize,
      include_totals: false,
      q,
    });
    users.push(...response.users);
    if (response.users.length < pageSize) break;
    page++;
  }

  return users;
}

interface GetUserByProviderParams {
  userAdapter: UserDataAdapter;
  tenant_id: string;
  username: string;
  provider: string;
  /**
   * Limit the match to one database connection. Every database connection
   * shares the `auth0` provider, so without a scope a lookup can return a
   * user from another database connection. Build it with
   * `resolveDatabaseConnectionScope`; `undefined` keeps the unscoped lookup.
   */
  connection?: DatabaseConnectionScope;
  /**
   * Only match users whose stored `connection` is exactly this name. Used for
   * providers that several connections share and whose users belong to one
   * connection only (`oidc`, `okta`, `oauth2`).
   */
  connectionName?: string;
}

export async function getUserByProvider({
  userAdapter,
  tenant_id,
  username,
  provider,
  connection,
  connectionName,
}: GetUserByProviderParams): Promise<User | null> {
  let userIdQuery: string;
  let field: "phone_number" | "email" | "username";

  if (provider === "sms") {
    field = "phone_number";
    userIdQuery = `phone_number:${escapeLuceneValue(username)}`;
  } else if (username.includes("@")) {
    // Email-based lookup
    // INVARIANT: plain usernames must not contain "@", enforced by
    // baseUserSchema in adapter-interfaces. This guarantees the heuristic
    // here never misclassifies a username as an email.
    field = "email";
    userIdQuery = `email:${escapeLuceneValue(username)}`;
  } else {
    // Username-based lookup (no @ sign means it's a plain username)
    field = "username";
    userIdQuery = `username:${escapeLuceneValue(username)}`;
  }

  const { users: found } = await userAdapter.list(tenant_id, {
    page: 0,
    per_page: 10,
    include_totals: false,
    q: `${userIdQuery} provider:${escapeLuceneValue(provider)}`,
  });
  const users = found.filter((user) => isSameIdentifier(user[field], username));

  const inConnection =
    connectionName === undefined
      ? users
      : users.filter((user) => user.connection === connectionName);
  const matches = connection
    ? inConnection
        .filter((user) => isUserInConnectionScope(user, connection))
        .sort(compareByConnectionScope(connection))
    : inConnection;

  if (!connection && matches.length > 1) {
    console.error("More than one user found for same username and provider");
  }

  return matches[0] || null;
}

/**
 * Order users by age (oldest first). When account-linking has to choose
 * which of two matching users should remain primary, the older account
 * wins — it has the longer history, accrued sessions, and is most likely
 * the canonical identity the user expects to keep.
 *
 * Falls back to `user_id` so the ordering is fully deterministic when
 * `created_at` is missing or identical (e.g. fixture rows seeded in the
 * same millisecond).
 */
export function compareUsersByAge(a: User, b: User): number {
  const aTime = a.created_at
    ? new Date(a.created_at).getTime()
    : Number.MAX_SAFE_INTEGER;
  const bTime = b.created_at
    ? new Date(b.created_at).getTime()
    : Number.MAX_SAFE_INTEGER;
  if (aTime !== bTime) return aTime - bTime;
  return (a.user_id || "").localeCompare(b.user_id || "");
}

/**
 * Order users by how recently they were used to log in (most recent first).
 *
 * Distinct from {@link compareUsersByAge}: that encodes the *linking* policy
 * ("the older account is canonical"), while this answers "which of these
 * accounts is the person actually using?" — the question behind the login
 * screen's last-used-strategy hint.
 *
 * Users that have never logged in sort last. Ties fall back to
 * `compareUsersByAge` so the ordering is fully deterministic.
 */
export function compareUsersByLastLogin(a: User, b: User): number {
  const toTime = (value?: string): number => {
    if (!value) return 0;
    const time = new Date(value).getTime();
    return Number.isNaN(time) ? 0 : time;
  };
  const aTime = toTime(a.last_login);
  const bTime = toTime(b.last_login);
  if (aTime !== bTime) return bTime - aTime;
  return compareUsersByAge(a, b);
}

interface UserExistsByEmailParams {
  userAdapter: UserDataAdapter;
  tenant_id: string;
  email: string;
}

/**
 * True when any user row carries this email — primary or secondary.
 *
 * The login screens' signup gates only need to know whether an account exists
 * for the address, never which row is canonical. Asking that narrower question
 * directly (rather than via {@link getPrimaryUserByEmail}) keeps them correct
 * on tenants running with user linking off, where several unlinked primaries
 * legitimately share an email, and avoids throwing on a dangling `linked_to`.
 */
export async function userExistsByEmail({
  userAdapter,
  tenant_id,
  email,
}: UserExistsByEmailParams): Promise<boolean> {
  const { users } = await userAdapter.list(tenant_id, {
    page: 0,
    per_page: 10,
    include_totals: false,
    q: `email:${escapeLuceneValue(email)}`,
  });

  return users.some((user) => isSameIdentifier(user.email, email));
}

/**
 * Whether `user` may be linked with others through the address `email`. Not
 * when it is a user of a social or enterprise connection who has that address
 * unverified.
 */
export function isLinkableByEmail(
  user: Pick<User, "provider" | "email" | "email_verified">,
  email: string,
): boolean {
  return (
    user.email_verified ||
    !user.email ||
    normalizeEmail(user.email) !== normalizeEmail(email) ||
    isUsernamePasswordProvider(user.provider) ||
    user.provider === "email" ||
    user.provider === "sms"
  );
}

interface GetPrimaryUserByEmailParams {
  userAdapter: UserDataAdapter;
  tenant_id: string;
  email: string;
  /**
   * Account-linking paths pass this to drop users that must never be a link
   * target (see `filterTrustedLinkTargets`). Users that are not
   * `isLinkableByEmail` are then left out as well, and so are linked users that
   * are blocked. Applied to the primaries, or to the resolved root when every
   * match is a secondary. When it drops them all,
   * no user is returned. Read paths (login lookup, forgot password) leave it
   * unset.
   */
  filterCandidates?: (users: User[]) => Promise<User[]>;
  /**
   * Log when more than one primary shares the email. Only meaningful on
   * account-linking paths, where duplicate primaries mean linking failed to
   * converge. With `userLinkingMode: "off"` several primaries per email is the
   * expected steady state (it's Auth0's default behaviour), so read paths
   * leave this off rather than logging an error on every login.
   */
  warnOnMultiplePrimaries?: boolean;
}

export async function getPrimaryUserByEmail({
  userAdapter,
  tenant_id,
  email,
  warnOnMultiplePrimaries = false,
  filterCandidates,
}: GetPrimaryUserByEmailParams): Promise<User | undefined> {
  const found = await getAllUsersByEmail(userAdapter, tenant_id, email);
  const users = found.filter(
    (user) =>
      isSameIdentifier(user.email, email) &&
      (!filterCandidates || isLinkableByEmail(user, email)),
  );

  if (users.length === 0) {
    return;
  }

  const unlinked = users.filter((user) => !user.linked_to);

  if (unlinked.length > 0) {
    const primaryUsers = filterCandidates
      ? await filterCandidates(unlinked)
      : unlinked;
    if (primaryUsers.length === 0) return undefined;

    if (warnOnMultiplePrimaries && primaryUsers.length > 1) {
      console.error("More than one primary user found for same email");
    }

    // Return the OLDEST primary so callers see the canonical account when
    // the data contains race-condition duplicates. Without this, the
    // returned primary depended on adapter list ordering and could flip
    // between calls, causing account-linking to pick the wrong direction.
    return [...primaryUsers].sort(compareUsersByAge)[0];
  }

  // Every match is a secondary — resolve the first one's chain to its root so
  // a cluster that is corrupt (deeper than one hop) still yields the canonical
  // account rather than a mid-chain row.
  let linked = users[0];
  if (filterCandidates) {
    linked = undefined;
    for (const user of users) {
      if (await isLinkBlocked(userAdapter, tenant_id, user)) continue;
      linked = user;
      break;
    }
  }
  if (!linked?.linked_to) return undefined;
  const rootId = await resolveClusterRootId(
    userAdapter,
    tenant_id,
    linked.linked_to,
  );
  const primaryAccount = await userAdapter.get(tenant_id, rootId);

  if (!primaryAccount) {
    throw new Error("Primary account not found");
  }

  if (filterCandidates) {
    if (!isLinkableByEmail(primaryAccount, email)) return undefined;
    const [trusted] = await filterCandidates([primaryAccount]);
    return trusted;
  }

  return primaryAccount;
}

interface GetLastUsedUserByEmailParams {
  userAdapter: UserDataAdapter;
  tenant_id: string;
  email: string;
}

/**
 * The account for `email` that was most recently logged in to.
 *
 * Used for UI hints that describe *this person's habits* — chiefly the
 * last-used-strategy shortcut on the identifier screen. When linking is off, an
 * email can map to several primaries (say a password account and a Google one);
 * picking the oldest, as {@link getPrimaryUserByEmail} does, would hand back
 * whichever account they happened to create first and hint at a login method
 * they may have abandoned. Picking by `last_login` follows the account actually
 * in use.
 *
 * Deliberately *not* provider-biased: preferring the password account would
 * push habitual social users to the password screen.
 *
 * When only secondaries match, the cluster root is returned — login updates
 * land on the primary, so that's where the hint lives. Unlike
 * `getPrimaryUserByEmail` a dangling `linked_to` yields `undefined` rather than
 * throwing; callers fall back to the tenant's default strategy, which is the
 * right outcome for a hint.
 */
export async function getLastUsedUserByEmail({
  userAdapter,
  tenant_id,
  email,
}: GetLastUsedUserByEmailParams): Promise<User | undefined> {
  const { users: found } = await userAdapter.list(tenant_id, {
    page: 0,
    per_page: 10,
    include_totals: false,
    q: `email:${escapeLuceneValue(email)}`,
  });
  const users = found.filter((user) => isSameIdentifier(user.email, email));

  if (users.length === 0) {
    return;
  }

  const primaryUsers = users.filter((user) => !user.linked_to);

  if (primaryUsers.length > 0) {
    return [...primaryUsers].sort(compareUsersByLastLogin)[0];
  }

  const linkedTo = users[0]?.linked_to;
  if (!linkedTo) {
    return;
  }

  const rootId = await resolveClusterRootId(userAdapter, tenant_id, linkedTo);
  return (await userAdapter.get(tenant_id, rootId)) ?? undefined;
}

/**
 * Hops followed before {@link resolveClusterRootId} gives up. Correct data is
 * one hop; anything deeper is corruption, and the cap keeps a malformed graph
 * from turning a token mint into an unbounded read loop.
 */
const MAX_LINK_DEPTH = 5;

/**
 * Walk `linked_to` from `userId` to the root of its cluster.
 *
 * Correct data resolves in a single hop — {@link linkUserTo} is the only writer
 * of `linked_to` and it keeps clusters flat. This follows the chain anyway, and
 * loudly, because pre-existing rows written before that invariant was enforced
 * can still be several hops deep: degrading to the right answer beats handing a
 * caller a mid-chain identity that reads as a different person.
 *
 * Returns `userId` unchanged when it is a root, is unknown to the adapter, or
 * carries a dangling link, so callers never lose the identity they started
 * with. Cycles and over-deep chains stop at the last id reached.
 */
export async function resolveClusterRootId(
  userAdapter: UserDataAdapter,
  tenant_id: string,
  userId: string,
): Promise<string> {
  let currentId = userId;
  const visited = new Set<string>([userId]);

  for (let depth = 0; depth < MAX_LINK_DEPTH; depth++) {
    const current = await userAdapter.get(tenant_id, currentId);
    if (!current?.linked_to) return currentId;

    if (visited.has(current.linked_to)) {
      console.error(
        `linked_to cycle detected resolving ${userId}; stopping at ${currentId}`,
      );
      return currentId;
    }
    if (depth > 0) {
      console.error(
        `linked_to chain deeper than one hop resolving ${userId} (at ${current.linked_to}); the cluster needs flattening`,
      );
    }

    visited.add(current.linked_to);
    currentId = current.linked_to;
  }

  console.error(
    `linked_to chain exceeded ${MAX_LINK_DEPTH} hops resolving ${userId}; stopping at ${currentId}`,
  );
  return currentId;
}

/**
 * Resolve a user to the primary of its linked cluster, falling back to the
 * given user when the link is dangling so callers never lose the identity they
 * started with.
 *
 * This is the single resolver every read path should use — token minting
 * (authorization-code, refresh-token, silent, token-exchange, password), the
 * forms engine, and anything else that needs the canonical identity behind a
 * session. Resolving through {@link resolveClusterRootId} means a cluster that
 * is already corrupt degrades to the correct answer instead of minting a token
 * for a mid-chain `sub`.
 */
export async function resolvePrimaryUser(
  userAdapter: UserDataAdapter,
  tenant_id: string,
  user: User,
): Promise<User> {
  if (!user.linked_to) {
    return user;
  }
  const rootId = await resolveClusterRootId(
    userAdapter,
    tenant_id,
    user.linked_to,
  );
  const primary = await userAdapter.get(tenant_id, rootId);
  return primary ?? user;
}

/** The accounts linked to this user, in every page. */
export async function listLinkedUsers(
  userAdapter: UserDataAdapter,
  tenant_id: string,
  user_id: string,
): Promise<User[]> {
  const per_page = 100;
  const linked: User[] = [];
  for (let page = 0; ; page++) {
    const { users } = await userAdapter.list(tenant_id, {
      page,
      per_page,
      q: `linked_to:${escapeLuceneValue(user_id)}`,
    });
    // Adapters that ignore `q` return every user; keep only the linked ones.
    for (const user of users) {
      if (user.linked_to === user_id) linked.push(user);
    }
    if (users.length < per_page) return linked;
  }
}

/** The stored ids of the accounts linked to this user. */
export async function listLinkedUserIds(
  userAdapter: UserDataAdapter,
  tenant_id: string,
  user_id: string,
): Promise<string[]> {
  const linked = await listLinkedUsers(userAdapter, tenant_id, user_id);
  return linked.map((user) => user.user_id);
}

/**
 * Whether this is a linked account that is blocked. It cannot sign in, and its
 * sessions, refresh tokens and codes end, also when its primary isn't blocked.
 */
export function isBlockedLinkedUser(user: User): boolean {
  return !!user.linked_to && !!user.blocked;
}

/**
 * Whether automatic linking must not go from `user` to its primary: `user`, or
 * a linked user on the way there, is blocked, and the primary isn't. A login
 * that ends at a blocked primary is refused, so the address has to keep leading
 * there.
 */
export async function isLinkBlocked(
  userAdapter: UserDataAdapter,
  tenant_id: string,
  user: User,
): Promise<boolean> {
  const visited = new Set<string>();
  let linkBlocked = false;
  let current: User | null = user;
  while (current?.linked_to && !visited.has(current.user_id)) {
    if (isBlockedLinkedUser(current)) linkBlocked = true;
    visited.add(current.user_id);
    current = await userAdapter.get(tenant_id, current.linked_to);
  }
  return linkBlocked && !current?.blocked;
}

interface LinkUserToParams {
  /**
   * Must be an *undecorated* adapter. {@link linkUserTo} is what the user-update
   * decorator's `linked_to` fast-path calls, so handing it a decorated adapter
   * would make its own writes re-enter that fast-path and recurse. Hook code
   * holding `ctx.env.data` should not call this — a plain
   * `users.update(id, { linked_to })` already routes through here.
   */
  userAdapter: UserDataAdapter;
  tenant_id: string;
  /** The user being demoted to a secondary. */
  userId: string;
  /** The intended primary. Resolved to its own cluster root first. */
  primaryId: string;
}

/**
 * Demote `userId` to a secondary of `primaryId`'s cluster — the one and only
 * way `linked_to` is ever set (issue #1250).
 *
 * Two things have to happen together for the graph to stay a single hop deep,
 * and doing either without the other silently corrupts it:
 *
 *  - **Resolve the target.** Linking onto a row that is itself a secondary
 *    would build a second hop, so the real root is resolved first.
 *  - **Repoint the children.** Any users already linked to `userId` are moved
 *    onto the root *before* `userId` is demoted. Skipping this strands them
 *    behind a now-secondary parent, where no resolver can reach them and they
 *    disappear from the API entirely.
 *
 * Callers get this for free: the decorator routes every single-field
 * `linked_to` update through here, so a bare
 * `users.update(id, { linked_to })` — from the management API, a consumer's
 * hook, or internal linking code — is safe by construction rather than by
 * remembering to call the right helper.
 *
 * This performs several writes (repoint, and on promotion also unlink), so
 * direct callers should pass an adapter bound to a transaction. The user-update
 * hook already does this via `data.transaction`, so callers going through
 * `users.update(id, { linked_to })` get atomicity automatically.
 *
 * Returns the cluster root `userId` was actually linked to, which may differ
 * from the requested `primaryId`.
 */
export async function linkUserTo({
  userAdapter,
  tenant_id,
  userId,
  primaryId,
}: LinkUserToParams): Promise<string> {
  if (userId === primaryId) {
    throw new JSONHTTPException(400, {
      message: "Cannot link a user to itself",
    });
  }

  const rootId = await resolveClusterRootId(userAdapter, tenant_id, primaryId);

  // The target already resolves back to the user being demoted. When it is a
  // direct secondary this is a promotion (e.g. the older secondary wins in
  // post-login linking): swap the roles instead of closing a 2-cycle
  // (issue #1251).
  if (rootId === userId) {
    const target = await userAdapter.get(tenant_id, primaryId);
    const separator = primaryId.indexOf("|");
    if (target?.linked_to === userId && separator > 0) {
      // Clear the promoted user's own link first so it is a root, then move
      // the demoted user's other children onto it, then demote last.
      await userAdapter.unlink(
        tenant_id,
        userId,
        primaryId.slice(0, separator),
        primaryId.slice(separator + 1),
      );
      await repointSecondaries(userAdapter, tenant_id, userId, primaryId);
      await userAdapter.update(tenant_id, userId, { linked_to: primaryId });
      return primaryId;
    }

    throw new JSONHTTPException(400, {
      message: "Cannot link a user to itself",
    });
  }

  // Repoint first: if this throws, `userId` is still a reachable primary and
  // its children are still reachable through it.
  await repointSecondaries(userAdapter, tenant_id, userId, rootId);

  await userAdapter.update(tenant_id, userId, { linked_to: rootId });

  return rootId;
}

/**
 * Move every user currently linked to `formerPrimaryId` onto `newPrimaryId`.
 *
 * Paginated — without this, a primary with more than one page of linked
 * accounts would leave the overflow pointing at a row that is about to become
 * a secondary, which is the exact 2-hop shape this all exists to prevent.
 */
async function repointSecondaries(
  userAdapter: UserDataAdapter,
  tenant_id: string,
  formerPrimaryId: string,
  newPrimaryId: string,
): Promise<void> {
  const pageSize = 100;
  while (true) {
    // Always read page 0: each iteration rewrites the rows it just read, so
    // they drop out of this query and the next page shifts down into it.
    const { users: secondaries } = await userAdapter.list(tenant_id, {
      page: 0,
      per_page: pageSize,
      include_totals: false,
      q: `linked_to:${escapeLuceneValue(formerPrimaryId)}`,
    });
    if (secondaries.length === 0) break;

    let written = 0;
    for (const sec of secondaries) {
      if (sec.user_id === newPrimaryId) continue;
      await userAdapter.update(tenant_id, sec.user_id, {
        linked_to: newPrimaryId,
      });
      written++;
    }
    // Only `newPrimaryId` itself was left on the page — nothing more to move.
    if (written === 0) break;
  }
}

/**
 * True for identities whose *login identifier* is the email address: the native
 * username-password providers (`auth0`/`auth2`) and the passwordless `email`
 * connection. For these, `email` is a credential — it's how the login row is
 * found (`getUserByProvider`), so it must stay consistent across a linked
 * cluster.
 *
 * Social identities carry `email` as ordinary profile data (re-synced from the
 * IdP on every login) and sms identities are keyed by `phone_number`, so neither
 * is email-identified and neither should have its `email` rewritten by a cascade.
 */
export function isEmailIdentifiedUser(
  user: Pick<User, "provider" | "connection">,
): boolean {
  if (isUsernamePasswordProvider(user.provider)) return true;
  return user.provider === "email" || user.connection === "email";
}

interface EmailConflictParams {
  /** Every user sharing the new address, as returned by {@link getUsersByEmail}. */
  candidates: User[];
  /** The identity whose email is being changed. */
  target: Pick<User, "user_id" | "provider" | "connection">;
  /**
   * The cluster root of the patched user. `target` may be the root itself or one
   * of its linked secondaries (when the caller passed `connection`).
   */
  clusterRootId: string;
  /**
   * The target's database connection scope, when the tenant has several
   * database connections (see `resolveDatabaseConnectionScope`). Between two
   * database users, "same connection" then means what the login lookups see:
   * a legacy row whose `connection` names no database connection counts as
   * part of every connection. Without a scope it is a plain name comparison.
   */
  connectionScope?: DatabaseConnectionScope;
}

/**
 * Find the user, if any, that genuinely blocks changing `target`'s email to an
 * address already present on other rows. The same rules apply to a username
 * change, with candidates from {@link getAllUsersByUsername}: usernames have
 * the same `(tenant_id, provider, username)` unique index.
 *
 * Two rows sharing an email is only a *conflict* when it makes a login ambiguous,
 * and login lookups are always provider-scoped (`getUserByProvider` filters on
 * `email:x provider:y`). So the check is scoped the way Auth0 scopes it — per
 * connection — with one hard floor from the storage layer:
 *
 * - **Same provider** → always a conflict, cluster-mate or not. The
 *   `(tenant_id, provider, email)` unique index makes a second row with that
 *   address unrepresentable, so the write cannot succeed; a 409 is the honest
 *   answer where allowing it would surface as a constraint-violation 500.
 * - **Same connection, different provider** → a conflict *between* clusters. Two
 *   `Username-Password-Authentication` rows (the `auth0`/`auth2` pair) sharing an
 *   address are competing login rows for one credential. Unknown/custom
 *   connections are included, so tenant-specific database connections keep the
 *   protection they have today.
 * - **Different connection** → not a conflict. An `sms` identity is keyed by
 *   `phone_number` and a social identity by its provider sub, so their `email` is
 *   ordinary profile data that can't shadow an email login. This mirrors the
 *   `phone_number` carve-out on the same route (#1162) and matches Auth0, where
 *   one address may exist across connections.
 * - **Cluster-mates** (the root and its secondaries) → not a conflict, provider
 *   permitting: they are the same person, and `cascadeEmailToLinkedIdentities`
 *   deliberately converges the cluster onto one address right after this check.
 *   Because AuthHero keeps secondaries as real rows (Auth0 folds them into the
 *   primary's `identities[]`), they'd otherwise surface here as "another user".
 */
export function findEmailConflict({
  candidates,
  target,
  clusterRootId,
  connectionScope,
}: EmailConflictParams): User | undefined {
  const bothDatabaseUsers = (candidate: User) =>
    isUsernamePasswordProvider(candidate.provider) &&
    isUsernamePasswordProvider(target.provider);
  return candidates.find((candidate) => {
    if (candidate.user_id === target.user_id) return false;
    if (candidate.provider === target.provider) return true;
    const isClusterMate =
      candidate.user_id === clusterRootId ||
      candidate.linked_to === clusterRootId;
    if (isClusterMate) return false;
    if (connectionScope && bothDatabaseUsers(candidate)) {
      return isUserInConnectionScope(candidate, connectionScope);
    }
    return candidate.connection === target.connection;
  });
}

interface CascadeEmailParams {
  userAdapter: UserDataAdapter;
  tenant_id: string;
  /** The cluster root (primary) user_id — its secondaries are enumerated. */
  primaryUserId: string;
  /** The row whose email the caller already updated; skipped by the cascade. */
  sourceUserId: string;
  email: string;
  email_verified: boolean;
}

/**
 * Propagate an email change across every *email-identified* identity in a linked
 * cluster so a merged user keeps a single login email.
 *
 * Because account-linking matches on a shared email, at link time every
 * email-identified identity in a cluster carries the same address. The only way
 * they diverge is a later email change on one of them — and when they diverge,
 * the login row for the *other* email-identified identities still carries the
 * old address, so the user can no longer sign in with the address now shown on
 * their profile (the classic "changed my email, can't log in with my password"
 * bug).
 *
 * This re-establishes the invariant: only email-identified rows are touched
 * ({@link isEmailIdentifiedUser}); sms (`phone_number`) and social (provider
 * sub) identifiers are never rewritten. `sourceUserId` is skipped (the caller
 * already wrote it). Each cascaded write goes through the normal decorated
 * `update`, so every affected identity emits its own `user.updated` event for
 * downstream propagation, and `email_verified` moves in lock-step so the whole
 * cluster shares one verification state.
 */
export async function cascadeEmailToLinkedIdentities({
  userAdapter,
  tenant_id,
  primaryUserId,
  sourceUserId,
  email,
  email_verified,
}: CascadeEmailParams): Promise<void> {
  const normalizedEmail = normalizeEmail(email);

  const applyTo = async (member: User) => {
    if (member.user_id === sourceUserId) return;
    if (!isEmailIdentifiedUser(member)) return;
    // Skip no-op writes so we don't bump updated_at / emit a spurious event.
    // Compared normalized on both sides so a legacy row stored with stray
    // whitespace is still rewritten to the canonical form rather than skipped.
    if (
      member.email === normalizedEmail &&
      member.email_verified === email_verified
    ) {
      return;
    }
    await userAdapter.update(tenant_id, member.user_id, {
      email: normalizedEmail,
      email_verified,
    });
  };

  // The cluster root, unless it's the row the caller already updated.
  if (primaryUserId !== sourceUserId) {
    const primary = await userAdapter.get(tenant_id, primaryUserId);
    if (primary) await applyTo(primary);
  }

  // Every secondary of the primary. Paginate — a cluster can exceed one page,
  // mirroring the loop in `linkUserTo`.
  const pageSize = 100;
  let page = 0;
  while (true) {
    const { users: secondaries } = await userAdapter.list(tenant_id, {
      page,
      per_page: pageSize,
      include_totals: false,
      q: `linked_to:${escapeLuceneValue(primaryUserId)}`,
    });
    if (secondaries.length === 0) break;
    for (const sec of secondaries) {
      await applyTo(sec);
    }
    if (secondaries.length < pageSize) break;
    page++;
  }
}

interface GetPrimaryUserByProviderParams {
  userAdapter: UserDataAdapter;
  tenant_id: string;
  username: string;
  provider: string;
  /** See {@link GetUserByProviderParams.connection}. */
  connection?: DatabaseConnectionScope;
}

export async function getPrimaryUserByProvider({
  userAdapter,
  tenant_id,
  username,
  provider,
  connection,
}: GetPrimaryUserByProviderParams): Promise<User | null> {
  const user = await getUserByProvider({
    userAdapter,
    tenant_id,
    username,
    provider,
    connection,
  });

  if (!user) {
    return null;
  }

  return resolvePrimaryUser(userAdapter, tenant_id, user);
}

interface RootAttributes {
  name?: string;
  given_name?: string;
  family_name?: string;
  nickname?: string;
  picture?: string;
  email_verified?: boolean;
  phone_number?: string;
  phone_verified?: boolean;
  middle_name?: string;
  profile?: string;
  website?: string;
  gender?: string;
  birthdate?: string;
  zoneinfo?: string;
  locale?: string;
  address?: Address;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Optional OIDC Core 5.1 claims promoted to the root when the IdP sends them,
// each capped at the narrowest column that stores it (the kysely/PlanetScale
// users table). An over-long value is dropped rather than truncated so a
// malformed upstream claim can't fail the user write mid-login; the raw value
// is still kept in profileData.
const OPTIONAL_STRING_CLAIMS: ReadonlyArray<
  readonly [
    "middle_name" | "gender" | "zoneinfo" | "locale" | "profile" | "website",
    number,
  ]
> = [
  ["middle_name", 100],
  ["gender", 50],
  ["zoneinfo", 100],
  ["locale", 64],
  ["profile", 2048],
  ["website", 2048],
];

// OIDC Core 5.1: YYYY, or YYYY-MM-DD where a withheld year is 0000.
const BIRTHDATE_PATTERN = /^\d{4}(-\d{2}-\d{2})?$/;

function isValidBirthdate(value: string): boolean {
  if (!BIRTHDATE_PATTERN.test(value)) return false;
  if (value.length === 4) return true;
  // A withheld year (0000) is checked against a leap year so 0000-02-29 passes.
  const year = Number(value.slice(0, 4)) || 2000;
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1) return false;
  // Day 0 of the next month is the last day of this one. setUTCFullYear,
  // unlike Date.UTC, doesn't map years 0-99 onto 1900-1999.
  const lastDay = new Date(0);
  lastDay.setUTCFullYear(year, month, 0);
  return day <= lastDay.getUTCDate();
}

const ADDRESS_KEYS = [
  "formatted",
  "street_address",
  "locality",
  "region",
  "postal_code",
  "country",
] as const;

// Keeps only the OIDC Core 5.1.1 address members — IdPs add their own (e.g.
// Vipps' `address_type`), which the root address schema doesn't carry.
function extractAddress(value: unknown): Address | undefined {
  if (!isRecord(value)) return undefined;
  const address: NonNullable<Address> = {};
  for (const key of ADDRESS_KEYS) {
    const member = value[key];
    if (typeof member === "string" && member) address[key] = member;
  }
  return Object.keys(address).length > 0 ? address : undefined;
}

// Root attributes are scalars except `address`, which comes back from the
// adapter as a fresh object — compare it by value so an unchanged address
// doesn't force a write on every login.
function isSameValue(a: unknown, b: unknown): boolean {
  if (isRecord(a) && isRecord(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) => isSameValue(a[key], b[key]));
  }
  return a === b;
}

/**
 * A flag like `email_verified`, which providers send as a boolean or as text.
 * Only `true` says yes: anything else that is sent counts as no.
 */
function readFlag(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value.trim().toLowerCase() === "true";
  return value === true;
}

function extractRootAttributesFromProfile(
  profileData: Record<string, unknown>,
): RootAttributes {
  const attrs: RootAttributes = {};

  if (typeof profileData.name === "string") attrs.name = profileData.name;
  if (typeof profileData.given_name === "string")
    attrs.given_name = profileData.given_name;
  if (typeof profileData.family_name === "string")
    attrs.family_name = profileData.family_name;
  if (typeof profileData.nickname === "string")
    attrs.nickname = profileData.nickname;
  if (typeof profileData.picture === "string")
    attrs.picture = profileData.picture;
  const emailVerified = readFlag(profileData.email_verified);
  if (emailVerified !== undefined) attrs.email_verified = emailVerified;
  if (typeof profileData.phone_number === "string") {
    attrs.phone_number = profileData.phone_number;
    // Only together with a number: the flag says nothing about a stored one.
    // OIDC uses "phone_number_verified", others use "phone_verified".
    attrs.phone_verified =
      readFlag(profileData.phone_number_verified) ??
      readFlag(profileData.phone_verified);
  }

  for (const [claim, maxLength] of OPTIONAL_STRING_CLAIMS) {
    const value = profileData[claim];
    if (typeof value === "string" && value && value.length <= maxLength) {
      attrs[claim] = value;
    }
  }
  if (
    typeof profileData.birthdate === "string" &&
    isValidBirthdate(profileData.birthdate)
  ) {
    attrs.birthdate = profileData.birthdate;
  }
  const address = extractAddress(profileData.address);
  if (address) attrs.address = address;

  return attrs;
}

interface GetOrCreateUserByProviderParams {
  client: EnrichedClient;
  username: string;
  provider: string;
  connection: string;
  /**
   * The connection's Self-Service SSO state (#1763). When set, an email is
   * only trusted inside the domains verified for the connection: elsewhere
   * `email_verified` is stored as `false`, whatever the identity provider
   * asserted, so email-based linking never acts on it.
   */
  selfService?: ConnectionSelfService | null;
  /**
   * `false` matches an existing user by `userId` only, never by email or
   * username. Defaults to `true`.
   */
  matchByIdentifier?: boolean;
  /**
   * The connection doesn't vouch for the email it asserts: it is stored with
   * `email_verified: false`, an existing user's `email_verified` is cleared,
   * and a linked primary's is left as it is.
   */
  emailUntrusted?: boolean;
  /**
   * When the provider sends no `email_verified`, a new user is stored as not
   * verified and no existing user is matched by email. What is stored for an
   * existing user stays. See `isEmailUnverifiedWithoutFlag`.
   */
  emailUnverifiedWithoutFlag?: boolean;
  userId?: string;
  /**
   * The identity provider's stable id of the user, when the user id is built
   * from something that can change. The user is found by this id first, and
   * a user id that belongs to another external id is refused.
   */
  externalIdentity?: { connection_id: string; external_id: string };
  profileData?: Record<string, unknown>;
  ip?: string;
  isSocial: boolean;
  set_user_root_attributes?:
    | "on_each_login"
    | "on_first_login"
    | "never_on_login";
}

/**
 * This function will either fetch an existing user for a provider or create it
 * @param param0
 * @returns
 */
export async function getOrCreateUserByProvider(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  params: GetOrCreateUserByProviderParams,
): Promise<User> {
  const {
    provider,
    connection,
    client,
    userId,
    isSocial,
    profileData = {},
    ip = "",
    set_user_root_attributes,
    selfService,
    matchByIdentifier = true,
    emailUntrusted = false,
    emailUnverifiedWithoutFlag = false,
    externalIdentity,
  } = params;

  // Normalized once, before the lookup, because this function both reads and
  // (on a miss) writes: a mixed-case identifier would miss the existing row
  // and then create a duplicate. Callers arrive with identifiers of varying
  // provenance — `loginSession.authParams.username`, which can carry an
  // un-normalized `login_hint` from /authorize, or an upstream IdP profile.
  // Only "@"-bearing identifiers are emails; plain usernames (which the
  // baseUserSchema invariant forbids from containing "@") and E.164 phone
  // numbers must keep their exact form.
  const username = params.username.includes("@")
    ? normalizeEmail(params.username)
    : params.username;

  const effectiveMode = set_user_root_attributes || "on_each_login";
  const rootAttrs =
    effectiveMode !== "never_on_login"
      ? extractRootAttributesFromProfile(profileData)
      : {};
  // Not a profile attribute: it applies to a new user in every mode.
  const sentEmailVerified = readFlag(profileData.email_verified);
  const assertedEmailVerified =
    sentEmailVerified ?? (emailUnverifiedWithoutFlag ? false : undefined);

  // Self-Service SSO guard: whoever configured the identity provider controls
  // what it asserts, so outside the connection's verified domains its
  // `email_verified` is never trusted.
  const untrustedEmail =
    emailUntrusted || isUntrustedSelfServiceEmail(selfService, username);

  // When the caller passes the upstream subject (social/enterprise callback,
  // refresh-token migration) the user id is deterministic, and it is the
  // stable identity: the stored email can drift from the IdP's (a user or
  // admin edit, an import, an IdP-side rename). Look up by id first and only
  // fall back to email + provider for older rows whose id isn't `provider|sub`.
  const expectedUserId = userId ? providerUserId(provider, userId) : undefined;
  // Database users of several connections share one provider, so their
  // identifier lookup is scoped to the target connection (#1702). Other
  // providers identify one connection already.
  const connectionScope = isUsernamePasswordProvider(provider)
    ? await resolveDatabaseConnectionScope(
        ctx.env.data.connections,
        client.tenant.id,
        connection,
      )
    : undefined;
  // samlp user ids embed the connection (samlp|{connection}|{nameid}) while
  // every SAML connection shares the `samlp` provider, so an email + provider
  // lookup would hand one SAML connection's user to another IdP that asserts
  // the same email. The fallback exists for rows from before ids were
  // provider|sub, which samlp never had: match the asserted subject only.
  const exactIdOnly = provider === "samlp" && expectedUserId !== undefined;
  // oidc, okta and oauth2 connections share their provider too, and their
  // subject (`{connection}|{sub}`, see buildFederatedSubject) includes the
  // connection, as in Auth0. Their users belong to one connection, so every
  // match below must be a user of this connection. Users created before the
  // connection was part of the id keep their `{provider}|{sub}` id. waad
  // users belong to one connection as well, with `waad|{sub}` ids.
  const withinConnection =
    provider !== "samlp" && matchesWithinConnection(provider);
  // SCIM provisioning checks the same older id (legacyFederatedUserId), so it
  // never creates a second user for a subject that already signs in here.
  const rawSubject =
    withinConnection && userId?.startsWith(`${connection}|`)
      ? userId.slice(connection.length + 1)
      : undefined;
  const legacyUserId =
    rawSubject !== undefined
      ? legacyFederatedUserId(
          { name: connection, strategy: provider },
          rawSubject,
        )
      : undefined;
  const isOwnConnection = (user: User | null): user is User =>
    !!user && (!withinConnection || user.connection === connection);
  const federated =
    externalIdentity && expectedUserId
      ? {
          tenant_id: client.tenant.id,
          connection: { id: externalIdentity.connection_id, name: connection },
          external_id: externalIdentity.external_id,
          user_id: expectedUserId,
        }
      : undefined;
  const refuseLogin = (
    description: string,
    details?: Record<string, unknown>,
  ) => {
    logMessage(ctx, client.tenant.id, {
      type: LogTypes.FAILED_LOGIN,
      description,
      connection,
      strategy: provider,
      details,
    });
    return new JSONHTTPException(400, {
      error: "access_denied",
      error_description:
        "You cannot sign in with this account. Contact the administrator.",
    });
  };
  const findByIdentifier = () =>
    getUserByProvider({
      userAdapter: ctx.env.data.users,
      tenant_id: client.tenant.id,
      username,
      provider,
      connection: connectionScope,
      connectionName: withinConnection ? connection : undefined,
    });
  const findExistingIdentity = async (): Promise<User | null> => {
    if (federated) {
      try {
        return await findFederatedUser(ctx.env.data, federated);
      } catch (err) {
        if (!(err instanceof IdentityConflictError)) throw err;
        throw refuseLogin(err.message);
      }
    }
    if (expectedUserId) {
      const byId = await ctx.env.data.users.get(
        client.tenant.id,
        expectedUserId,
      );
      if (isOwnConnection(byId) || exactIdOnly) {
        return byId;
      }
    }
    if (legacyUserId) {
      const byLegacyId = await ctx.env.data.users.get(
        client.tenant.id,
        legacyUserId,
      );
      if (isOwnConnection(byLegacyId)) {
        return byLegacyId;
      }
    }
    // An address the provider has not verified doesn't say who signs in.
    if (!matchByIdentifier || assertedEmailVerified === false) {
      return null;
    }
    const match = await findByIdentifier();
    // Nor does one that the stored user never had verified: the stored address
    // may not be confirmed.
    return match && isLinkableByEmail(match, username) ? match : null;
  };

  // A deactivated (blocked) identity can't sign in, whether or not it is
  // linked to another user. A blocked primary is refused when tokens are
  // issued.
  const resolveIdentity = async (identity: User): Promise<User> => {
    const primary = await resolvePrimaryUser(
      ctx.env.data.users,
      client.tenant.id,
      identity,
    );
    if (identity.blocked && primary.user_id !== identity.user_id) {
      logMessage(ctx, client.tenant.id, {
        type: LogTypes.FAILED_LOGIN,
        description: "User is blocked",
        userId: identity.user_id,
        connection,
        strategy: provider,
      });
      throw new JSONHTTPException(400, {
        error: "access_denied",
        error_description: "User is blocked",
      });
    }
    return primary;
  };
  let identity = await findExistingIdentity();
  let user = identity ? await resolveIdentity(identity) : null;

  let wasCreated = false;

  if (!user) {
    const userData = {
      user_id: expectedUserId ?? providerUserId(provider, userIdGenerate()),
      email:
        connection !== "sms" && username.includes("@") ? username : undefined,
      phone_number: connection === "sms" ? username : rootAttrs.phone_number,
      username:
        !username.includes("@") && connection !== "sms" ? username : undefined,
      name: rootAttrs.name || username,
      given_name: rootAttrs.given_name,
      family_name: rootAttrs.family_name,
      nickname: rootAttrs.nickname,
      picture: rootAttrs.picture,
      phone_verified: rootAttrs.phone_verified,
      middle_name: rootAttrs.middle_name,
      profile: rootAttrs.profile,
      website: rootAttrs.website,
      gender: rootAttrs.gender,
      birthdate: rootAttrs.birthdate,
      zoneinfo: rootAttrs.zoneinfo,
      locale: rootAttrs.locale,
      address: rootAttrs.address,
      provider,
      connection,
      email_verified: untrustedEmail
        ? false
        : (assertedEmailVerified ?? (isSocial || connection === "email")),
      last_ip: ip,
      is_social: isSocial,
      last_login: new Date().toISOString(),
      profileData: JSON.stringify(profileData),
    };

    if (federated) {
      // Claimed before the user exists, so that another identity with the
      // same user id can't adopt it while the registration hooks run.
      await rememberFederatedUser(ctx.env.data, federated, federated.user_id);
    }
    try {
      user = await ctx.env.data.users.create(client.tenant.id, userData);
      wasCreated = true;
    } catch (err) {
      // Concurrent social callback already created this user. Read back the
      // winner's row and fall through to the existing-user branch so the
      // login completes for both racers. createUserHooks threw before its
      // post-registration hooks ran, so the winner's flow emits the single
      // post-user-registration event.
      if ((err as { status?: unknown })?.status !== 409) {
        throw err;
      }
      identity = await findExistingIdentity();
      if (!identity) {
        // The user this login would have matched by address, had both the
        // provider and the stored user the address verified.
        const sameAddress =
          matchByIdentifier && !exactIdOnly && !federated
            ? await findByIdentifier()
            : null;
        if (sameAddress) {
          let problem = `${sameAddress.user_id} has the same email, not verified.`;
          let resolution =
            "Delete that user unless you know it belongs to the same person: whoever signs in as that user keeps access. If you are sure, set its email to verified.";
          if (assertedEmailVerified === false) {
            problem = `the provider doesn't say that the email is verified, and ${sameAddress.user_id} has it.`;

            resolution = `Have it verified there. Or check that it is the same person, create ${userData.user_id} without an email and link it to that user.`;
          }
          if (emailUnverifiedWithoutFlag && sentEmailVerified === undefined) {
            resolution = `The provider never says it. Check that it is the same person, create ${userData.user_id} without an email and link it to that user.`;
          }
          throw refuseLogin(
            `Sign-in through ${connection} refused: ${problem} ${resolution}`,
            {
              reason:
                assertedEmailVerified === false
                  ? "email_not_verified"
                  : "existing_email_not_verified",
              connection,
              user_id: userData.user_id,
              // The description is cut at 256 characters.
              resolution,
              existing_user_id: sameAddress.user_id,
              existing_connection: sameAddress.connection,
            },
          );
        }
        // google-apps users (`federated`) are only matched in their connection.
        if (withinConnection || exactIdOnly || federated) {
          // The id, email or username is taken by a user of another
          // connection, which this login does not sign in to. Answer like
          // other refused logins (back to the login page) rather than with a
          // bare conflict, and tell the administrator which user it is.
          const existing =
            (expectedUserId
              ? await ctx.env.data.users.get(client.tenant.id, expectedUserId)
              : null) ??
            (await getUserByProvider({
              userAdapter: ctx.env.data.users,
              tenant_id: client.tenant.id,
              username,
              provider,
            }));
          const holder = existing
            ? `user ${existing.user_id} of connection ${existing.connection || "(none)"}`
            : `a user of another connection`;
          logMessage(ctx, client.tenant.id, {
            type: LogTypes.FAILED_LOGIN,
            description: matchByIdentifier
              ? `Sign-in through ${connection} refused: ${holder} has the same id, email or username. To allow it, create the ${connection} user without that email and link it to that user.`
              : `Sign-in through ${connection} refused: ${holder} has the same id, email or username, and ${connection} matches users by id only. To allow it, set the connection's Realms to its directory, or create the ${connection} user without that email and link it to that user.`,
            connection,
            strategy: provider,
            details: {
              connection,
              user_id: userData.user_id,
              existing_user_id: existing?.user_id,
              existing_connection: existing?.connection,
            },
          });
          throw new JSONHTTPException(400, {
            error: "access_denied",
            error_description:
              "You cannot sign in with this account. Contact the administrator.",
          });
        }
        throw err;
      }
      user = await resolveIdentity(identity);
    }

    ctx.set("user_id", user.user_id);
  }

  if (federated) {
    await rememberFederatedUser(
      ctx.env.data,
      federated,
      // `create` returns the primary when the new user was linked.
      identity?.user_id ?? federated.user_id,
    );
  }

  const syncRootAttributes = effectiveMode === "on_each_login";
  // A self-service secondary, or one whose connection doesn't vouch for its
  // email, authenticates its linked primary, but the primary's verification
  // belongs to a different identity.
  const preservePrimaryVerification =
    (!!selfService || emailUntrusted) &&
    !!identity &&
    identity.user_id !== user.user_id;
  const clearEmailVerification =
    !preservePrimaryVerification &&
    (untrustedEmail || isUntrustedSelfServiceEmail(selfService, user.email));

  if (!wasCreated && (syncRootAttributes || clearEmailVerification)) {
    // Root sync retains the account's email. An assertion for another address
    // cannot change verification for that retained address.
    let emailVerified: boolean | undefined;
    if (clearEmailVerification) {
      emailVerified = false;
    } else if (
      !preservePrimaryVerification &&
      user.email &&
      normalizeEmail(user.email) === username
    ) {
      emailVerified = rootAttrs.email_verified;
    }
    const updates: Record<string, unknown> = {
      ...(syncRootAttributes
        ? { ...rootAttrs, profileData: JSON.stringify(profileData) }
        : {}),
      email_verified: emailVerified,
    };
    // The number follows the provider, so the flag of the replaced number
    // must not stay with the new one.
    if (
      syncRootAttributes &&
      user.phone_verified &&
      rootAttrs.phone_number !== undefined &&
      rootAttrs.phone_number !== user.phone_number &&
      rootAttrs.phone_verified === undefined
    ) {
      updates.phone_verified = false;
    }
    // Filter out undefined values to avoid overwriting existing data, and
    // drop fields whose stored value already matches — most logins sync an
    // unchanged profile, and skipping the no-op write saves a DB round-trip
    // on the hot path.
    const currentUser: Record<string, unknown> = { ...user };
    const changedUpdates = Object.fromEntries(
      Object.entries(updates).filter(
        ([key, value]) =>
          value !== undefined && !isSameValue(currentUser[key], value),
      ),
    );
    if (Object.keys(changedUpdates).length > 0) {
      // The merged object below is what this request uses, so the response
      // doesn't need to wait for the write — defer it past the response on
      // Workers. Without an ExecutionContext (Node, tests) stay synchronous.
      const userId = user.user_id;
      const updatePromise = ctx.env.data.users.update(
        client.tenant.id,
        userId,
        changedUpdates,
      );
      try {
        ctx.executionCtx.waitUntil(
          updatePromise.catch((err) => {
            console.error(`Deferred profile sync failed for ${userId}`, err);
          }),
        );
      } catch {
        await updatePromise;
      }
      user = { ...user, ...changedUpdates };
    }
  }

  return user;
}
