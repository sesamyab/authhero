import { OpenAPIHono } from "@hono/zod-openapi";
import { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { JSONHTTPException } from "../../errors/json-http-exception";
import { isUniqueConstraintError } from "../../errors/is-unique-constraint-error";
import {
  LogTypes,
  Connection,
  Group,
  GroupInsert,
  GroupUpdate,
  GroupWriteCondition,
  ScimConfiguration,
  User,
  DataAdapters,
  TenantOperation,
  escapeLuceneValue,
  isUniqueViolation,
} from "@authhero/adapter-interfaces";
import { AuthHeroConfig, Bindings, Variables } from "../../types";
import { applyConfigMiddleware } from "../../middlewares/apply-config";
import { getBaseData, setRequestData } from "../../helpers/request-data";
import { tenantMiddleware } from "../../middlewares/tenant";
import { clientInfoMiddleware } from "../../middlewares/client-info";
import { outboxMiddleware } from "../../middlewares/outbox";
import { LogsDestination } from "../../helpers/outbox-destinations/logs";
import { LogStreamDestination } from "../../helpers/outbox-destinations/log-streams";
import { createArchiveDestinations } from "../../helpers/default-destinations";
import { CodeHookDestination } from "../../helpers/outbox-destinations/code-hooks";
import { WebhookDestination } from "../../helpers/outbox-destinations/webhooks";
import { createServiceToken } from "../../helpers/service-token";
import { RegistrationFinalizerDestination } from "../../helpers/outbox-destinations/registration-finalizer";
import { serverTimingMiddleware } from "../../helpers/server-timing";
import { composeAuthData } from "../../helpers/compose-auth-data";
import { createInMemoryCache } from "../../adapters/cache/in-memory";
import { scimAuthMiddleware } from "../../middlewares/scim-auth";
import { logMessage } from "../../helpers/logging";
import { normalizeEmail } from "../../utils/email";
import { revokeUserSessions } from "../../helpers/revoke-user-sessions";
import { prepareUserDeletion } from "../../hooks/user-deletion";
import {
  ScimError,
  SCIM_CONTENT_TYPE,
  scimErrorBody,
  scimListResponse,
} from "../../helpers/scim/responses";
import {
  parseScimFilter,
  evaluateScimFilter,
  asSingleEquality,
  UnsupportedFilterError,
} from "../../helpers/scim/filter";
import { applyScimPatch } from "../../helpers/scim/patch";
import {
  userToScimResource,
  scimResourceToUserFields,
  canonicalizeScimUserResource,
  userToFilterAttributes,
  ScimUserResource,
} from "../../helpers/scim/user-mapping";
import {
  assertScimIdentifierLengths,
  resolveScimUserId,
} from "../../helpers/scim/user-id";
import {
  CompiledScimMapping,
  assertMappedFilterSupported,
  compileScimMapping,
  mappedPatchToUser,
  mappedResourceToUser,
  MappedWrite,
  mappedUserName,
  userNameField,
} from "../../helpers/scim/mapping";
import {
  serviceProviderConfig,
  resourceTypes,
  schemas,
  SCIM_MAX_RESULTS,
} from "../../helpers/scim/discovery";
import {
  groupToScimResource,
  groupToFilterAttributes,
  parseDisplayName,
  parseExternalId,
  parseMemberIds,
  scimAttr,
  ScimGroupResource,
} from "../../helpers/scim/group-mapping";
import { parseGroupPatch, MemberStep } from "../../helpers/scim/group-patch";
import {
  INLINE_MEMBER_CHANGES,
  MembershipChange,
  MembershipPlan,
  cancelGroupOperations,
  drainGroupOperations,
  listAllMemberIds,
  stageMembershipChanges,
  releaseMembershipChanges,
  abandonMembershipChanges,
  releasePublishedOperations,
  type GroupAttributes,
  supportsStaging,
  unfinishedGroupOperations,
  usersOutsideConnection,
} from "../../helpers/scim/group-members";
import { waitUntil } from "../../helpers/wait-until";
import { getProviderFromConnection } from "../../strategies";

const MAX_LIST_SCAN = 1000;
const DEFAULT_COUNT = 100;
const EXTERNAL_ID_BATCH = 50;

// `q` values are Lucene-ish: spaces split tokens, ` OR ` is split out before
// quoting is even considered, and a `"` unbalances quoting. A value carrying
// any of those cannot be embedded in a `q` string without changing its
// meaning, so it takes the in-memory path instead.
const Q_SAFE_VALUE = /^[^\s"]+$/;

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;

interface ScimContext {
  tenant_id: string;
  connection_id: string;
  connection: Connection;
  configuration: ScimConfiguration;
  /** The connection's custom attribute mapping; null for the default. */
  mapping: CompiledScimMapping | null;
  data: DataAdapters & {
    scimExternalIds: NonNullable<DataAdapters["scimExternalIds"]>;
  };
  baseUrl: string;
}

async function resolveScim(ctx: Ctx): Promise<ScimContext> {
  const tenant_id = ctx.var.tenant_id!;
  const connection_id = ctx.req.param("connection_id")!;
  const data = ctx.env.data;
  if (!data.scimConfigurations || !data.scimExternalIds) {
    throw new ScimError(501, "SCIM is not supported by this deployment");
  }
  const connection = await data.connections.get(tenant_id, connection_id);
  if (!connection) {
    throw new ScimError(404, "Connection not found");
  }
  const configuration = await data.scimConfigurations.get(
    tenant_id,
    connection_id,
  );
  if (!configuration) {
    throw new ScimError(404, "SCIM is not configured for this connection");
  }
  const origin = new URL(ctx.req.url).origin;
  return {
    tenant_id,
    connection_id,
    connection,
    configuration,
    mapping: compileScimMapping(configuration.mapping),
    data: data as ScimContext["data"],
    baseUrl: `${origin}/scim/v2/connections/${connection_id}`,
  };
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// A User resource body must be a JSON object; `null`, arrays and scalars are
// rejected before any attribute is read.
async function readUserResourceBody(
  ctx: Ctx,
): Promise<Record<string, unknown>> {
  const parsed: unknown = await ctx.req.json().catch(() => {
    throw new ScimError(400, "Invalid JSON body");
  });
  if (!isJsonObject(parsed)) {
    throw new ScimError(
      400,
      "Request body must be a JSON object",
      "invalidSyntax",
    );
  }
  return canonicalizeScimUserResource(parsed);
}

// ServiceProviderConfig advertises `filter.maxResults`, so honour it: a larger
// requested count is clamped rather than served.
function clampCount(requested: number): number {
  return Math.min(SCIM_MAX_RESULTS, Math.max(0, requested));
}

function scimJson(
  ctx: Ctx,
  body: unknown,
  status: 200 | 201,
  location?: string,
): Response {
  const headers: Record<string, string> = {
    "content-type": SCIM_CONTENT_TYPE,
  };
  if (location) headers.location = location;
  return ctx.body(JSON.stringify(body), status, headers);
}

async function externalIdFor(
  s: ScimContext,
  user_id: string,
): Promise<string | undefined> {
  const mapping = await s.data.scimExternalIds.getByUserId(
    s.tenant_id,
    s.connection_id,
    user_id,
  );
  return mapping?.external_id;
}

/**
 * externalIds for a batch of users. The adapter has no bulk lookup, so resolve
 * them concurrently in bounded batches rather than one sequential round trip
 * per user (a filter scan otherwise costs one query per scanned user).
 */
async function externalIdsFor(
  s: ScimContext,
  users: User[],
): Promise<Map<string, string | undefined>> {
  const byUserId = new Map<string, string | undefined>();
  for (let i = 0; i < users.length; i += EXTERNAL_ID_BATCH) {
    const batch = users.slice(i, i + EXTERNAL_ID_BATCH);
    const resolved = await Promise.all(
      batch.map((user) => externalIdFor(s, user.user_id)),
    );
    batch.forEach((user, idx) => byUserId.set(user.user_id, resolved[idx]));
  }
  return byUserId;
}

// User ids carry `|`, and whatever the identity provider put in the attribute
// they are built from (`@`, `/`, spaces, ...).
function userLocation(s: ScimContext, user_id: string): string {
  return `${s.baseUrl}/Users/${encodeURIComponent(user_id)}`;
}

function toResourceWith(
  s: ScimContext,
  user: User,
  externalId: string | undefined,
): ScimUserResource {
  return userToScimResource(
    user,
    externalId,
    userLocation(s, user.user_id),
    s.mapping,
  );
}

async function toResource(
  s: ScimContext,
  user: User,
): Promise<ScimUserResource> {
  return toResourceWith(s, user, await externalIdFor(s, user.user_id));
}

async function toResources(
  s: ScimContext,
  users: User[],
): Promise<ScimUserResource[]> {
  const externalIds = await externalIdsFor(s, users);
  return users.map((user) =>
    toResourceWith(s, user, externalIds.get(user.user_id)),
  );
}

// A user only belongs to this SCIM connection if its connection matches.
function inConnection(s: ScimContext, user: User | null): user is User {
  return !!user && user.connection === s.connection.name;
}

async function loadUserInConnection(
  s: ScimContext,
  user_id: string,
): Promise<User | null> {
  const user = await s.data.users.get(s.tenant_id, user_id);
  return inConnection(s, user) ? user : null;
}

/**
 * Resolve a SCIM `userName` to a user of this connection. The targeted `q`
 * lookup is only usable for values that can't rewrite the query grammar (see
 * `Q_SAFE_VALUE`); anything else falls back to the in-memory scan, which never
 * interpolates the value at all. Either way the result is re-checked against
 * the connection, so a user of another connection can never be returned.
 */
async function findByUserName(
  s: ScimContext,
  rawUserName: string,
): Promise<User | null> {
  if (s.mapping) {
    const target = userNameField(s.mapping);
    // userName stored outside email/username can only be compared in memory.
    if (!target) return findByMappedUserName(s, s.mapping, rawUserName);
    // A username never holds "@", so such a userName cannot match one; it
    // must not fall through to the email column and match another user.
    if (target === "username" && rawUserName.includes("@")) return null;
  }
  const isEmail = rawUserName.includes("@");
  const field = isEmail ? "email" : "username";
  // Provisioning payloads routinely carry padded values. Normalizing an
  // email-shaped `userName` the same way the write path does keeps the lookup
  // on the canonical row instead of missing it and provisioning a duplicate.
  const userName = isEmail ? normalizeEmail(rawUserName) : rawUserName;

  let candidates: User[];
  if (Q_SAFE_VALUE.test(userName)) {
    const { users } = await s.data.users.list(s.tenant_id, {
      page: 0,
      per_page: 5,
      include_totals: false,
      q: `${field}:${escapeLuceneValue(userName)} connection:${escapeLuceneValue(s.connection.name)}`,
    });
    // Under a mapping, a row found by its column must also expose that
    // value as its userName (a user with both an email and a username shows
    // only the email).
    const { mapping } = s;
    candidates = mapping
      ? users.filter(
          (u) =>
            mappedUserName(mapping, u)?.toLowerCase() ===
            userName.toLowerCase(),
        )
      : users;
  } else {
    const wanted = userName.toLowerCase();
    const { users } = await listConnectionUsers(s);
    candidates = users.filter(
      (u) =>
        (
          (s.mapping
            ? mappedUserName(s.mapping, u)
            : (u.email ?? u.username)) ?? ""
        ).toLowerCase() === wanted,
    );
  }

  const inThisConnection = candidates.filter((u) => inConnection(s, u));
  return (
    inThisConnection.find((u) => !u.linked_to) ?? inThisConnection[0] ?? null
  );
}

/**
 * userName lookup for a mapping that stores it outside `email`/`username`:
 * the whole connection is compared in memory, and a scan that did not cover
 * every user cannot rule out a match, so it is refused rather than answered.
 */
async function findByMappedUserName(
  s: ScimContext,
  mapping: CompiledScimMapping,
  userName: string,
): Promise<User | null> {
  const scan = await listConnectionUsers(s);
  if (scan.truncated) {
    throw new ScimError(
      400,
      `userName is mapped to a field that cannot be searched and this connection holds more than ${MAX_LIST_SCAN} users; map userName to email or username`,
      "tooMany",
    );
  }
  const wanted = userName.toLowerCase();
  return (
    scan.users.find(
      (user) => mappedUserName(mapping, user)?.toLowerCase() === wanted,
    ) ?? null
  );
}

async function findByExternalId(
  s: ScimContext,
  externalId: string,
): Promise<User | null> {
  const mapping = await s.data.scimExternalIds.getByExternalId(
    s.tenant_id,
    s.connection_id,
    externalId,
  );
  if (!mapping) return null;
  return loadUserInConnection(s, mapping.user_id);
}

/**
 * The matching-row count of a `users.list({ include_totals: true })` call. Both
 * adapters report it in `length` (`total` is left unset), so read it from there
 * and fall back to the page size if an adapter omits it.
 */
function totalFrom(result: { users: User[]; length?: number }): number {
  return typeof result.length === "number"
    ? result.length
    : result.users.length;
}

/**
 * Every SCIM read is over the connection's *primary* users: a linked identity
 * is folded into its primary and is not a SCIM resource of its own. The
 * exclusion has to happen in the query rather than on the returned rows —
 * filtering afterwards leaves the page, the offset and the count query
 * describing different populations, which makes a page come back short, shifts
 * what an offset points at, and (because the count still includes linked rows)
 * makes the connection look larger than the scan covered.
 */
function connectionQuery(s: ScimContext): string {
  return `connection:${s.connection.name} -_exists_:linked_to`;
}

interface ConnectionUsers {
  users: User[];
  /** The adapter's own count of the connection's users, never the scan size. */
  total: number;
  /** True when the connection holds more users than the scan collected. */
  truncated: boolean;
}

/**
 * Scan up to `MAX_LIST_SCAN` users of the connection, together with the
 * adapter's real total. The total comes from the count query rather than the
 * collected page, so a truncated scan is visible to the caller instead of
 * silently reporting the cap as the whole population.
 */
async function listConnectionUsers(s: ScimContext): Promise<ConnectionUsers> {
  const collected: User[] = [];
  let page = 0;
  let total = 0;
  const perPage = 100;
  while (collected.length < MAX_LIST_SCAN) {
    const result = await s.data.users.list(s.tenant_id, {
      page,
      per_page: perPage,
      include_totals: true,
      q: connectionQuery(s),
    });
    if (page === 0) total = totalFrom(result);
    collected.push(...result.users);
    if (result.users.length < perPage) break;
    page++;
  }
  return { users: collected, total, truncated: total > collected.length };
}

/**
 * A single page of the connection's users, resolved by the adapter rather than
 * by scanning. `startIndex`/`count` are the SCIM window; when it aligns to a
 * page boundary (how every IdP pages) the offset goes straight to the DB, so
 * deep pagination costs nothing extra. An unaligned window is served by
 * over-fetching from the start, which is bounded by `MAX_LIST_SCAN`.
 */
async function pageConnectionUsers(
  s: ScimContext,
  offset: number,
  count: number,
): Promise<{ users: User[]; total: number }> {
  const aligned = count > 0 && offset % count === 0;
  if (!aligned && offset + count > MAX_LIST_SCAN) {
    throw new ScimError(
      400,
      `startIndex is beyond the supported window (${MAX_LIST_SCAN}) for this count; page with a count that divides startIndex - 1`,
      "invalidValue",
    );
  }

  const per_page = aligned ? count : offset + count;
  const result = await s.data.users.list(s.tenant_id, {
    page: aligned && count > 0 ? offset / count : 0,
    per_page,
    include_totals: true,
    q: connectionQuery(s),
  });
  // The rows are already the primaries-only population the count describes, so
  // the unaligned branch can drop the leading `offset` of them directly.
  return {
    users: aligned ? result.users : result.users.slice(offset),
    total: totalFrom(result),
  };
}

// ---------------------------------------------------------------------------
// Query (shared by GET /Users and POST /Users/.search)
// ---------------------------------------------------------------------------

async function queryUsers(
  s: ScimContext,
  filter: string | undefined,
  startIndex: number,
  count: number,
): Promise<{ resources: ScimUserResource[]; total: number }> {
  // Targeted lookups for the single-eq filters IdPs send before create.
  if (filter) {
    let ast;
    try {
      ast = parseScimFilter(filter);
    } catch (err) {
      if (err instanceof UnsupportedFilterError) {
        throw new ScimError(501, err.message, "invalidFilter");
      }
      throw new ScimError(400, (err as Error).message, "invalidFilter");
    }

    if (s.mapping) assertMappedFilterSupported(s.mapping, ast);

    const single = asSingleEquality(ast);
    if (single && typeof single.value === "string") {
      const attr = single.attribute.toLowerCase();
      let match: User | null = null;
      if (attr === "username") match = await findByUserName(s, single.value);
      else if (attr === "externalid")
        match = await findByExternalId(s, single.value);
      if (attr === "username" || attr === "externalid") {
        const resources = match ? [await toResource(s, match)] : [];
        return { resources, total: resources.length };
      }
    }

    // General case: scan the connection and evaluate in memory. That can only
    // answer honestly if the scan covered every user — a filter evaluated over
    // a truncated scan would report matches past the cap as absent, which for
    // a provisioning client means "create a duplicate". Say so instead.
    const scan = await listConnectionUsers(s);
    if (scan.truncated) {
      throw new ScimError(
        400,
        `This filter is evaluated over the connection's users and it holds more than ${MAX_LIST_SCAN}; narrow the filter to userName or externalId`,
        "tooMany",
      );
    }

    const externalIds = await externalIdsFor(s, scan.users);
    const matched = scan.users.filter((user) =>
      evaluateScimFilter(
        ast,
        userToFilterAttributes(user, externalIds.get(user.user_id), s.mapping),
      ),
    );
    const pageSlice = matched.slice(startIndex - 1, startIndex - 1 + count);
    const resources = pageSlice.map((user) =>
      toResourceWith(s, user, externalIds.get(user.user_id)),
    );
    return { resources, total: matched.length };
  }

  const { users, total } = await pageConnectionUsers(s, startIndex - 1, count);
  return { resources: await toResources(s, users), total };
}

// ---------------------------------------------------------------------------
// Create / replace / patch shared write helpers
// ---------------------------------------------------------------------------

/**
 * The user fields a create (POST) or replace (PUT) body writes, through the
 * connection's custom mapping or the default one.
 */
function writeFromResource(
  s: ScimContext,
  resource: Record<string, unknown>,
  current?: User,
): MappedWrite {
  if (s.mapping) return mappedResourceToUser(s.mapping, resource, current);
  const { externalId, ...fields } = scimResourceToUserFields(resource);
  return { fields, externalId, userName: fields.email ?? fields.username };
}

/**
 * Uniqueness checks for a PUT or PATCH, run before anything is saved so a
 * refused request leaves the profile untouched: the externalId must not be
 * claimed by another user, and under a custom mapping a changed userName must
 * not be another user's.
 */
async function assertReplaceIsUnique(
  s: ScimContext,
  user: User,
  write: MappedWrite,
): Promise<void> {
  if (write.externalId) {
    const claimed = await s.data.scimExternalIds.getByExternalId(
      s.tenant_id,
      s.connection_id,
      write.externalId,
    );
    if (claimed && claimed.user_id !== user.user_id) {
      throw new ScimError(
        409,
        "A user with this externalId already exists",
        "uniqueness",
      );
    }
  }
  if (!s.mapping || !write.userName) return;
  const previous = mappedUserName(s.mapping, user);
  if (previous?.toLowerCase() === write.userName.toLowerCase()) return;
  const existing = await findByUserName(s, write.userName);
  if (existing && existing.user_id !== user.user_id) {
    throw new ScimError(
      409,
      "A user with this userName already exists",
      "uniqueness",
    );
  }
}

async function upsertExternalId(
  s: ScimContext,
  user_id: string,
  externalId: string | undefined,
): Promise<void> {
  if (!externalId) return;
  const existing = await s.data.scimExternalIds.getByUserId(
    s.tenant_id,
    s.connection_id,
    user_id,
  );
  if (existing && existing.external_id === externalId) return;

  // externalId is unique per connection, so a value already claimed by another
  // user is a SCIM uniqueness conflict, not a 500 out of the unique index.
  const claimed = await s.data.scimExternalIds.getByExternalId(
    s.tenant_id,
    s.connection_id,
    externalId,
  );
  if (claimed && claimed.user_id !== user_id) {
    if (await s.data.users.get(s.tenant_id, claimed.user_id)) {
      throw new ScimError(
        409,
        "A user with this externalId already exists",
        "uniqueness",
      );
    }
    // Left behind by a user that was deleted outside SCIM. Without this, the
    // identity provider could never provision that person again. If the user
    // was provisioned again since the check above, nothing is removed and the
    // unique index answers the conflict below.
    await s.data.scimExternalIds.removeOrphaned(
      s.tenant_id,
      s.connection_id,
      claimed.user_id,
    );
  }

  if (existing) {
    // externalId is immutable in practice; replace by remove+create.
    await s.data.scimExternalIds.remove(s.tenant_id, s.connection_id, user_id);
  }
  try {
    await s.data.scimExternalIds.create(s.tenant_id, {
      connection_id: s.connection_id,
      external_id: externalId,
      user_id,
    });
  } catch (err) {
    // Put the previous mapping back so the user doesn't end up with no
    // externalId at all, then report a lost race on the unique index as a
    // conflict.
    if (existing) {
      await s.data.scimExternalIds
        .create(s.tenant_id, {
          connection_id: s.connection_id,
          external_id: existing.external_id,
          user_id,
        })
        .catch(() => undefined);
    }
    if (!isUniqueViolation(err)) throw err;
    throw new ScimError(
      409,
      "A user with this externalId already exists",
      "uniqueness",
    );
  }
}

/**
 * Remove a user this request created but can't finish provisioning, so the
 * identity provider's retry starts clean instead of hitting a 409. The normal
 * delete runs first, so receivers of the registration event also get a
 * deletion event; a hook that refuses deletions doesn't keep the half-created
 * user alive. Never throws: the caller reports the original failure.
 */
async function discardCreatedUser(
  s: ScimContext,
  user_id: string,
): Promise<void> {
  try {
    await s.data.users.remove(s.tenant_id, user_id);
  } catch {
    try {
      await s.data.transaction((trx) => trx.users.remove(s.tenant_id, user_id));
    } catch (err) {
      console.error(`Removing half-created SCIM user ${user_id} failed:`, err);
    }
  }
}

function userExistsConflict(): ScimError {
  return new ScimError(409, "The user already exists", "uniqueness");
}

// ---------------------------------------------------------------------------
// Groups (#1883): SCIM groups are `connection` groups of this connection.
// ---------------------------------------------------------------------------

// How long the accepting request keeps working off staged membership changes
// in the background before leaving the rest to the resume sweep.
const GROUP_MEMBERS_KICK_MS = 10_000;

interface ScimGroupContext extends ScimContext {
  groups: NonNullable<DataAdapters["groups"]>;
  userGroups: NonNullable<DataAdapters["userGroups"]>;
}

function requireGroups(s: ScimContext): ScimGroupContext {
  const { groups, userGroups } = s.data;
  if (!groups || !userGroups) {
    throw new ScimError(501, "Groups are not supported by this deployment");
  }
  return { ...s, groups, userGroups };
}

async function loadGroupInConnection(
  s: ScimGroupContext,
  groupId: string,
): Promise<Group> {
  const group = await s.groups.get(s.tenant_id, groupId);
  if (
    !group ||
    group.type !== "connection" ||
    group.connection_id !== s.connection_id
  ) {
    throw new ScimError(404, "Group not found");
  }
  return group;
}

/** True unless `excludedAttributes` names `members`. */
function includesMembers(excludedAttributes: string | undefined): boolean {
  if (!excludedAttributes) return true;
  return !excludedAttributes
    .split(",")
    .some((attr) => attr.trim().toLowerCase() === "members");
}

async function toGroupResource(
  s: ScimGroupContext,
  group: Group,
  withMembers: boolean,
): Promise<ScimGroupResource> {
  const members = withMembers
    ? await listAllMemberIds(s.data, s.tenant_id, group.id)
    : undefined;
  return groupToScimResource(group, s.baseUrl, members);
}

function groupConflict(): ScimError {
  return new ScimError(
    409,
    "A group with this displayName or externalId already exists",
    "uniqueness",
  );
}

function isConflict(err: unknown): boolean {
  return err instanceof HTTPException && err.status === 409;
}

async function createConnectionGroup(
  s: ScimGroupContext,
  insert: GroupInsert,
): Promise<Group> {
  try {
    return await s.groups.create(s.tenant_id, insert);
  } catch (err) {
    if (isConflict(err)) throw groupConflict();
    throw err;
  }
}

async function assertMembersInConnection(
  s: ScimGroupContext,
  userIds: string[],
): Promise<void> {
  const outside = await usersOutsideConnection(
    s.data,
    s.tenant_id,
    s.connection.name,
    userIds,
  );
  const [first] = outside;
  if (first !== undefined) {
    throw new ScimError(
      400,
      `Member "${first}" is not a user of this connection`,
      "invalidValue",
    );
  }
}

/** Collapse membership steps into one change per user. */
function planChanges(
  steps: MemberStep[],
  current: string[] | undefined,
): MembershipChange[] {
  const plan = new MembershipPlan();
  for (const step of steps) {
    switch (step.kind) {
      case "add":
        plan.add(step.ids);
        break;
      case "remove":
        plan.remove(step.ids);
        break;
      case "replace":
        plan.replaceAll(current ?? [], step.ids);
        break;
      case "removeAll":
        plan.removeAll(current ?? []);
        break;
    }
  }
  return plan.resolve(current ? new Set(current) : undefined);
}

function addedUserIds(changes: MembershipChange[]): string[] {
  return changes.filter((c) => c.op === "add").map((c) => c.user_id);
}

/**
 * Cancel a group's queued membership changes and wait until none of them is
 * mid-write. Answers 503 when that does not happen in time, so the client
 * retries rather than racing a write it superseded.
 */
async function cancelQueuedChanges(
  s: ScimGroupContext,
  queued: TenantOperation[],
): Promise<void> {
  if (!(await cancelGroupOperations(s.data, queued))) {
    throw new ScimError(
      503,
      "Earlier membership changes to this group are still being applied; retry the request",
    );
  }
}

/** How a planned membership change is written. */
type MemberWrite =
  | { mode: "inline"; changes: MembershipChange[] }
  | { mode: "staged"; changes: MembershipChange[] };

/**
 * Decide how membership steps are written, before anything is written. Steps
 * are collapsed into one change per user, so the write is idempotent. Small
 * change sets are applied in the request and are validated here (an unknown
 * user is a 400); large ones, or any change while the group still has queued
 * changes, are staged as a durable tenant operation and worked off in the
 * background, where an unknown user is recorded as a failed row instead.
 *
 * A full replacement cancels the group's queued changes here too (a 503 when
 * they cannot be fenced), so every way the request can be rejected happens
 * before the caller writes the group's attributes. Resolves null when the
 * membership does not change.
 */
async function planMemberSteps(
  s: ScimGroupContext,
  group: Group,
  steps: MemberStep[],
): Promise<MemberWrite | null> {
  if (steps.length === 0) return null;
  const staging = supportsStaging(s.data);
  let queued = staging
    ? await unfinishedGroupOperations(s.data, s.tenant_id, group.id)
    : [];

  let current: string[] | undefined;
  let validated = false;
  let mustStage = false;
  if (steps.some((st) => st.kind === "replace" || st.kind === "removeAll")) {
    current = await listAllMemberIds(s.data, s.tenant_id, group.id);
    // A full replacement defines the whole member set, so it supersedes any
    // changes still queued for the group.
    if (queued.length > 0) {
      // A replacement that will be rejected must not cancel accepted work,
      // so the request is decided on this preview, before cancelling: an
      // inline-sized change set is validated now, a larger one is staged
      // (unknown users become failed rows) even if the cancelled work
      // shrinks it to inline size.
      const preview = planChanges(steps, current);
      if (preview.length > INLINE_MEMBER_CHANGES) {
        mustStage = true;
      } else {
        await assertMembersInConnection(s, addedUserIds(preview));
      }
      // Adds that appear only after the re-read below were members when
      // the preview was taken, so they need no second check.
      validated = true;
      await cancelQueuedChanges(s, queued);
      queued = [];
      // Read again: the cancelled operations may have committed a chunk
      // before they stopped.
      current = await listAllMemberIds(s.data, s.tenant_id, group.id);
    }
  }

  const changes = planChanges(steps, current);
  if (changes.length === 0) return null;

  if (
    !staging ||
    (!mustStage &&
      queued.length === 0 &&
      changes.length <= INLINE_MEMBER_CHANGES)
  ) {
    if (!validated) {
      await assertMembersInConnection(s, addedUserIds(changes));
    }
    return { mode: "inline", changes };
  }
  return { mode: "staged", changes };
}

function userIdsFor(
  changes: MembershipChange[],
  op: MembershipChange["op"],
): string[] {
  return changes.filter((c) => c.op === op).map((c) => c.user_id);
}

async function mapGroupConflict<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (isConflict(err)) throw groupConflict();
    throw err;
  }
}

/**
 * Create a group with a planned membership change. Inline members are written
 * in the same atomic write as the group (one batch on D1). Staged members are
 * queued once the group exists; when queueing fails the new group is removed
 * again, so a retry of the same request creates it rather than hitting a 409.
 */
async function createGroupWithMembers(
  ctx: Ctx,
  s: ScimGroupContext,
  insert: GroupInsert,
  write: MemberWrite | null,
): Promise<Group> {
  if (write?.mode === "inline") {
    return mapGroupConflict(() =>
      s.groups.createWithMembers(
        s.tenant_id,
        insert,
        userIdsFor(write.changes, "add"),
      ),
    );
  }
  const group = await createConnectionGroup(s, insert);
  if (write?.mode === "staged") {
    try {
      await stageMemberWrite(ctx, s, group, write.changes);
    } catch (err) {
      await s.groups.remove(s.tenant_id, group.id).catch((error) => {
        console.warn(
          `Removing SCIM group ${group.id} after failed staging failed:`,
          error instanceof Error ? error.message : error,
        );
      });
      throw err;
    }
  }
  return group;
}

/** How often a compare-and-set attribute write is tried before a 503. */
const ATTRIBUTE_WRITE_ATTEMPTS = 3;

function conditionOf(group: Group): GroupWriteCondition {
  return {
    name: group.name,
    ...(group.external_id !== undefined
      ? { external_id: group.external_id }
      : {}),
  };
}

/**
 * Write a group's attributes as a compare-and-set on the name and external id
 * last seen. A held membership job is released once the group has the
 * attributes its request wrote, so no rename may overwrite those before the
 * job is released: when the group changed since it was read, it is read
 * again, held jobs whose attributes it now has are released, and the write is
 * retried (503 after {@link ATTRIBUTE_WRITE_ATTEMPTS}).
 */
async function writeAttributes(
  s: ScimGroupContext,
  group: Group,
  updates: GroupUpdate,
  write: (condition: GroupWriteCondition | undefined) => Promise<boolean>,
): Promise<void> {
  if (Object.keys(updates).length === 0) {
    if (!(await mapGroupConflict(() => write(undefined)))) {
      throw new ScimError(404, "Group not found");
    }
    return;
  }
  let current = group;
  for (let attempt = 1; ; attempt++) {
    if (await mapGroupConflict(() => write(conditionOf(current)))) return;
    // 404 when the group is gone; otherwise it was renamed meanwhile.
    current = await loadGroupInConnection(s, group.id);
    if (attempt >= ATTRIBUTE_WRITE_ATTEMPTS) {
      throw new ScimError(
        503,
        "The group changed while it was being written; retry the request",
      );
    }
    await releasePublishedOperations(s.data, s.tenant_id, group.id);
  }
}

/**
 * Update a group's attributes with a planned membership change. Inline
 * changes are written in the same atomic write as the attributes (one batch
 * on D1). Staged ones are queued held, the attributes are written, and only
 * then is the job released. Attribute writes are compare-and-set (see
 * {@link writeAttributes}).
 */
async function updateGroupWithMembers(
  ctx: Ctx,
  s: ScimGroupContext,
  group: Group,
  updates: GroupUpdate,
  write: MemberWrite | null,
): Promise<void> {
  const updateOnly = (condition: GroupWriteCondition | undefined) =>
    s.groups.update(s.tenant_id, group.id, updates, condition);
  if (write?.mode === "inline") {
    const members = {
      add: userIdsFor(write.changes, "add"),
      remove: userIdsFor(write.changes, "remove"),
    };
    await writeAttributes(s, group, updates, (condition) =>
      s.groups.updateWithMembers(
        s.tenant_id,
        group.id,
        updates,
        members,
        condition,
      ),
    );
    return;
  }
  if (write?.mode === "staged") {
    const attributes = {
      ...(updates.name !== undefined ? { name: updates.name } : {}),
      ...(updates.external_id !== undefined
        ? { external_id: updates.external_id }
        : {}),
    };
    // The attributes are written while the staged job is held, so a failed
    // staging leaves them unchanged and a failed attribute write leaves no
    // job behind.
    await stageMemberWrite(
      ctx,
      s,
      group,
      write.changes,
      Object.keys(attributes).length > 0
        ? {
            attributes,
            write: () => writeAttributes(s, group, updates, updateOnly),
          }
        : undefined,
    );
    return;
  }
  if (Object.keys(updates).length > 0) {
    await writeAttributes(s, group, updates, updateOnly);
  }
}

async function stageMemberWrite(
  ctx: Ctx,
  s: ScimGroupContext,
  group: Group,
  changes: MembershipChange[],
  held?: { attributes: GroupAttributes; write: () => Promise<void> },
): Promise<void> {
  const operation = await stageMembershipChanges(s.data, {
    tenantId: s.tenant_id,
    groupId: group.id,
    connectionId: s.connection_id,
    connectionName: s.connection.name,
    changes,
    ...(held ? { hold: held.attributes } : {}),
  });
  if (held) {
    try {
      await held.write();
    } catch (err) {
      // Unreleased, it would only fail once STAGING_TIMEOUT_MS passes.
      await abandonMembershipChanges(s.data, operation.id).catch((error) => {
        console.warn(
          `Abandoning scim_group_members ${operation.id} failed:`,
          error instanceof Error ? error.message : error,
        );
      });
      throw err;
    }
    // The attributes are committed, so the request succeeds either way: a
    // pass that finds them on the group releases the job if this cannot.
    await releaseMembershipChanges(s.data, operation.id, changes.length).catch(
      (error) => {
        console.warn(
          `Releasing scim_group_members ${operation.id} failed; the next pass releases it:`,
          error instanceof Error ? error.message : error,
        );
      },
    );
  }
  logMessage(ctx, s.tenant_id, {
    type: LogTypes.SUCCESSFUL_SCIM_OPERATION,
    description: `SCIM group ${group.id}: ${changes.length} membership changes queued as ${operation.id}`,
    connection: s.connection.name,
    connection_id: s.connection_id,
  });
  waitUntil(
    ctx,
    drainGroupOperations(s.data, s.tenant_id, group.id, {
      deadline: Date.now() + GROUP_MEMBERS_KICK_MS,
    }).catch((error) => {
      console.warn(
        `Initial pass for scim_group_members ${operation.id} failed:`,
        error instanceof Error ? error.message : error,
      );
    }),
  );
}

/**
 * A held membership job is released once the group has the attributes its
 * request wrote. A rename would erase that evidence, so release such jobs
 * first; when that fails the request fails before it writes anything.
 */
async function releaseBeforeRename(
  s: ScimGroupContext,
  groupId: string,
  updates: GroupUpdate,
): Promise<void> {
  if (Object.keys(updates).length === 0) return;
  await releasePublishedOperations(s.data, s.tenant_id, groupId);
}

/**
 * Reject a rename or external id change that would collide with another group
 * of the connection, before membership planning can cancel queued work. The
 * write itself still enforces uniqueness (a concurrent writer is a 409 too).
 */
async function assertGroupAttributesFree(
  s: ScimGroupContext,
  groupId: string,
  updates: GroupUpdate,
): Promise<void> {
  const taken = async (filter: { name?: string; external_id?: string }) => {
    const { groups } = await s.groups.list(s.tenant_id, {
      connection_id: s.connection_id,
      ...filter,
      per_page: 2,
    });
    return groups.some((g) => g.id !== groupId);
  };
  if (
    (updates.name !== undefined && (await taken({ name: updates.name }))) ||
    (updates.external_id && (await taken({ external_id: updates.external_id })))
  ) {
    throw groupConflict();
  }
}

async function listConnectionGroups(
  s: ScimGroupContext,
): Promise<{ groups: Group[]; truncated: boolean }> {
  const collected: Group[] = [];
  const perPage = 100;
  let page = 0;
  let total = 0;
  while (collected.length < MAX_LIST_SCAN) {
    const result = await s.groups.list(s.tenant_id, {
      connection_id: s.connection_id,
      type: "connection",
      page,
      per_page: perPage,
      include_totals: true,
    });
    if (page === 0) total = result.total ?? result.length;
    collected.push(...result.groups);
    if (result.groups.length < perPage) break;
    page++;
  }
  return { groups: collected, truncated: total > collected.length };
}

/** The requested window of `matches`; the total counts all of them. */
function windowOf(
  matches: Group[],
  startIndex: number,
  count: number,
): { groups: Group[]; total: number } {
  return {
    groups: matches.slice(startIndex - 1, startIndex - 1 + count),
    total: matches.length,
  };
}

async function queryGroups(
  s: ScimGroupContext,
  filter: string | undefined,
  startIndex: number,
  count: number,
): Promise<{ groups: Group[]; total: number }> {
  if (filter) {
    let ast;
    try {
      ast = parseScimFilter(filter);
    } catch (err) {
      if (err instanceof UnsupportedFilterError) {
        throw new ScimError(501, err.message, "invalidFilter");
      }
      throw new ScimError(
        400,
        err instanceof Error ? err.message : String(err),
        "invalidFilter",
      );
    }

    // Targeted lookups for the lookups IdPs send before create.
    const single = asSingleEquality(ast);
    if (single && typeof single.value === "string") {
      const attr = single.attribute.toLowerCase();
      if (attr === "displayname" || attr === "externalid") {
        const result = await s.groups.list(s.tenant_id, {
          connection_id: s.connection_id,
          type: "connection",
          ...(attr === "displayname"
            ? { name: single.value }
            : { external_id: single.value }),
          page: 0,
          per_page: 1,
        });
        return windowOf(result.groups, startIndex, count);
      }
      if (attr === "id") {
        const group = await s.groups.get(s.tenant_id, single.value);
        const found =
          group &&
          group.type === "connection" &&
          group.connection_id === s.connection_id
            ? [group]
            : [];
        return windowOf(found, startIndex, count);
      }
    }

    const scan = await listConnectionGroups(s);
    if (scan.truncated) {
      throw new ScimError(
        400,
        `This filter is evaluated over the connection's groups and it holds more than ${MAX_LIST_SCAN}; narrow the filter to displayName or externalId`,
        "tooMany",
      );
    }
    // Exact, like the targeted displayName / externalId / id lookups above,
    // so a clause matches the same groups alone and inside a compound filter.
    const matched = scan.groups.filter((group) =>
      evaluateScimFilter(ast, groupToFilterAttributes(group), {
        caseExact: true,
      }),
    );
    return {
      groups: matched.slice(startIndex - 1, startIndex - 1 + count),
      total: matched.length,
    };
  }

  const offset = startIndex - 1;
  const aligned = count > 0 && offset % count === 0;
  if (!aligned && offset + count > MAX_LIST_SCAN) {
    throw new ScimError(
      400,
      `startIndex is beyond the supported window (${MAX_LIST_SCAN}) for this count; page with a count that divides startIndex - 1`,
      "invalidValue",
    );
  }
  const result = await s.groups.list(s.tenant_id, {
    connection_id: s.connection_id,
    type: "connection",
    page: aligned && count > 0 ? offset / count : 0,
    per_page: aligned ? count : offset + count,
    include_totals: true,
  });
  return {
    groups: aligned ? result.groups : result.groups.slice(offset),
    total: result.total ?? result.length,
  };
}

async function listGroupsResponse(
  ctx: Ctx,
  s: ScimGroupContext,
  filter: string | undefined,
  startIndex: number,
  count: number,
  withMembers: boolean,
): Promise<Response> {
  const { groups, total } = await queryGroups(s, filter, startIndex, count);
  const resources: ScimGroupResource[] = [];
  for (const group of groups) {
    resources.push(await toGroupResource(s, group, withMembers));
  }
  return scimJson(
    ctx,
    scimListResponse(resources, total, startIndex, resources.length),
    200,
  );
}

function logScimGroup(
  ctx: Ctx,
  s: ScimContext,
  description: string,
  group_id: string,
): void {
  logMessage(ctx, s.tenant_id, {
    type: LogTypes.SUCCESSFUL_SCIM_OPERATION,
    description: `${description} (${group_id})`,
    connection: s.connection.name,
    connection_id: s.connection_id,
  });
}

function logScim(
  ctx: Ctx,
  s: ScimContext,
  description: string,
  user_id?: string,
): void {
  logMessage(ctx, s.tenant_id, {
    type: LogTypes.SUCCESSFUL_SCIM_OPERATION,
    description,
    connection: s.connection.name,
    connection_id: s.connection_id,
    ...(user_id
      ? { userId: user_id, targetType: "user", targetId: user_id }
      : {}),
  });
}

/** Mount connection-scoped SCIM provisioning with user lifecycle hooks and outbox delivery. */
export function createScimApi(config: AuthHeroConfig) {
  // Built once here rather than per request: the archive destinations validate
  // their config in the constructor, and `getDestinations` runs in the outbox
  // middleware's `finally` after the handler has committed. A bad config must
  // fail `init()`, not a request whose writes already succeeded.
  const archiveDestinations = createArchiveDestinations(config.outbox);
  const app = new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>();

  app.onError((err, ctx) => {
    if (err instanceof ScimError) {
      return ctx.body(
        JSON.stringify(scimErrorBody(err.status, err.message, err.scimType)),
        err.status,
        { "content-type": SCIM_CONTENT_TYPE },
      );
    }
    if (err instanceof HTTPException && err.status < 500) {
      const body =
        err instanceof JSONHTTPException ? JSON.parse(err.message) : undefined;
      const message =
        typeof body?.message === "string" ? body.message : err.message;
      return ctx.body(
        JSON.stringify(scimErrorBody(err.status, message)),
        err.status,
        {
          "content-type": SCIM_CONTENT_TYPE,
        },
      );
    }
    // Anything else is a bug or an adapter failure: log the detail, but never
    // hand an internal message to the IdP.
    console.error("SCIM request failed:", err);
    return ctx.body(JSON.stringify(scimErrorBody(500, "Internal error")), 500, {
      "content-type": SCIM_CONTENT_TYPE,
    });
  });

  app.use(applyConfigMiddleware(config));
  app.use(serverTimingMiddleware);
  app.use(
    outboxMiddleware({
      getOutbox: (ctx) => getBaseData(ctx, config.dataAdapter).outbox,
      getDestinations: (ctx) => {
        const base = getBaseData(ctx, config.dataAdapter);
        return [
          new LogsDestination(base.logs),
          new WebhookDestination(
            base.hooks,
            async (tenantId) => {
              const token = await createServiceToken(ctx, tenantId, "webhook");
              return token.access_token;
            },
            { webhookInvoker: config.webhookInvoker },
          ),
          new CodeHookDestination(base, ctx.env.codeExecutor, {
            logCapture: config.actionExecutionLogs,
          }),
          new RegistrationFinalizerDestination(base.users),
          ...(base.logStreams
            ? [new LogStreamDestination(base.logStreams)]
            : []),
          ...archiveDestinations,
        ];
      },
    }),
  );
  app.use(async (ctx, next) => {
    const cacheAdapter =
      config.dataAdapter.cache ||
      createInMemoryCache({
        defaultTtlSeconds: 0,
        maxEntries: 100,
        cleanupIntervalMs: 0,
      });
    const data = composeAuthData({
      ctx,
      rawData: getBaseData(ctx, config.dataAdapter),
      cacheAdapter,
      defaultTtl: config.dataAdapter.cache ? 300 : 0,
      nonBundleEntities: ["clients", "forms"],
    });
    setRequestData(ctx, data);
    return next();
  });
  app.use(clientInfoMiddleware).use(tenantMiddleware).use(scimAuthMiddleware);

  // --- Discovery ---
  app.get("/ServiceProviderConfig", async (ctx) => {
    const s = await resolveScim(ctx);
    return scimJson(
      ctx,
      serviceProviderConfig(`${s.baseUrl}/ServiceProviderConfig`),
      200,
    );
  });
  app.get("/ResourceTypes", async (ctx) => {
    const s = await resolveScim(ctx);
    return scimJson(ctx, resourceTypes(s.baseUrl), 200);
  });
  app.get("/Schemas", async (ctx) => {
    const s = await resolveScim(ctx);
    return scimJson(ctx, schemas(s.baseUrl), 200);
  });

  // --- List / search ---
  app.get("/Users", async (ctx) => {
    const s = await resolveScim(ctx);
    const startIndex = Math.max(
      1,
      parseInt(ctx.req.query("startIndex") ?? "1", 10) || 1,
    );
    const count = clampCount(
      parseInt(ctx.req.query("count") ?? String(DEFAULT_COUNT), 10) ||
        DEFAULT_COUNT,
    );
    const { resources, total } = await queryUsers(
      s,
      ctx.req.query("filter"),
      startIndex,
      count,
    );
    return scimJson(
      ctx,
      scimListResponse(resources, total, startIndex, resources.length),
      200,
    );
  });

  app.post("/Users/.search", async (ctx) => {
    const s = await resolveScim(ctx);
    const body = await ctx.req.json().catch(() => ({}));
    const startIndex = Math.max(1, Number(body.startIndex) || 1);
    const count = clampCount(
      Number(body.count ?? DEFAULT_COUNT) || DEFAULT_COUNT,
    );
    const { resources, total } = await queryUsers(
      s,
      typeof body.filter === "string" ? body.filter : undefined,
      startIndex,
      count,
    );
    return scimJson(
      ctx,
      scimListResponse(resources, total, startIndex, resources.length),
      200,
    );
  });

  // --- Get one ---
  app.get("/Users/:id", async (ctx) => {
    const s = await resolveScim(ctx);
    const user = await loadUserInConnection(s, ctx.req.param("id"));
    if (!user) throw new ScimError(404, "User not found");
    return scimJson(ctx, await toResource(s, user), 200);
  });

  // --- Create ---
  app.post("/Users", async (ctx) => {
    const s = await resolveScim(ctx);
    const body = await readUserResourceBody(ctx);

    // Before the mapping, which expects the identifiers to be strings.
    const { userId: user_id, legacyUserId } = resolveScimUserId(
      s.connection,
      s.configuration,
      body,
    );
    if (body.userName !== undefined && typeof body.userName !== "string") {
      throw new ScimError(400, "userName must be a string", "invalidValue");
    }
    const { fields, externalId, userName } = writeFromResource(s, body);
    if (!userName) {
      throw new ScimError(400, "userName is required", "invalidValue");
    }
    assertScimIdentifierLengths({
      email: fields.email,
      username: fields.username,
      externalId,
    });

    // Uniqueness: userName and externalId are unique within the connection.
    const existingUser = await findByUserName(s, userName);
    if (existingUser) {
      throw new ScimError(
        409,
        "A user with this userName already exists",
        "uniqueness",
      );
    }
    if (externalId) {
      const existing = await findByExternalId(s, externalId);
      if (existing) {
        throw new ScimError(
          409,
          "A user with this externalId already exists",
          "uniqueness",
        );
      }
    }

    // Ids are unique in the whole tenant.
    if (await s.data.users.get(s.tenant_id, user_id)) {
      throw userExistsConflict();
    }
    // A user of this connection with the older `{strategy}|{value}` id is the
    // same person: logins on the connection find them by that id as long as
    // no user has the current one.
    if (legacyUserId) {
      const existing = await s.data.users.get(s.tenant_id, legacyUserId);
      if (existing?.connection === s.connection.name) {
        throw userExistsConflict();
      }
    }

    const insert = {
      ...fields,
      user_id,
      blocked: fields.blocked ?? false,
      email_verified: true,
      is_social: false,
      provider: getProviderFromConnection(s.connection),
      connection: s.connection.name,
    };
    let user: User;
    try {
      user = await s.data.users.create(s.tenant_id, insert);
    } catch (err) {
      // A concurrent request created the user, or the email or username is
      // taken by another user with the same strategy.
      if (isUniqueConstraintError(err)) throw userExistsConflict();
      throw err;
    }

    try {
      if (externalId) {
        await upsertExternalId(s, user_id, externalId);
      } else {
        // The id may have belonged to a user deleted outside SCIM. Don't let
        // the new user inherit that user's externalId.
        await s.data.scimExternalIds.remove(
          s.tenant_id,
          s.connection_id,
          user_id,
        );
      }
    } catch (err) {
      await discardCreatedUser(s, user_id);
      throw err;
    }
    logScim(ctx, s, "SCIM user provisioned", user_id);

    // When account linking attached the new user to an existing one, `create`
    // returns that primary. The SCIM resource is the identity provisioned
    // here: the primary may belong to another connection, where this client
    // can't address it.
    if (user.user_id !== user_id) {
      const provisioned = await s.data.users.get(s.tenant_id, user_id);
      if (!provisioned) {
        throw new ScimError(
          500,
          "The provisioned user could not be read back; retry the request",
        );
      }
      user = provisioned;
    }
    return scimJson(
      ctx,
      await toResource(s, user),
      201,
      userLocation(s, user.user_id),
    );
  });

  // --- Replace (PUT) ---
  app.put("/Users/:id", async (ctx) => {
    const s = await resolveScim(ctx);
    const user = await loadUserInConnection(s, ctx.req.param("id"));
    if (!user) throw new ScimError(404, "User not found");

    const body = await readUserResourceBody(ctx);
    const write = writeFromResource(s, body, user);
    await assertReplaceIsUnique(s, user, write);
    const { externalId, fields: userFields } = write;

    const willBlock = userFields.blocked === true && !user.blocked;
    await s.data.users.update(s.tenant_id, user.user_id, userFields);
    await upsertExternalId(s, user.user_id, externalId);
    if (willBlock) await revokeUserSessions(ctx, s.tenant_id, user.user_id);
    logScim(ctx, s, "SCIM user replaced", user.user_id);

    const updated = await s.data.users.get(s.tenant_id, user.user_id);
    return scimJson(ctx, await toResource(s, updated!), 200);
  });

  // --- Patch ---
  app.patch("/Users/:id", async (ctx) => {
    const s = await resolveScim(ctx);
    const user = await loadUserInConnection(s, ctx.req.param("id"));
    if (!user) throw new ScimError(404, "User not found");

    const body = (await ctx.req.json().catch(() => {
      throw new ScimError(400, "Invalid JSON body");
    })) as { Operations?: unknown };
    const operations = Array.isArray(body.Operations) ? body.Operations : [];
    if (operations.length === 0) {
      throw new ScimError(400, "PATCH requires Operations", "invalidValue");
    }

    const current = await toResource(s, user);
    let patched: Record<string, unknown>;
    try {
      patched = applyScimPatch(
        current,
        operations as { op: string; path?: string; value?: unknown }[],
      );
    } catch (err) {
      throw new ScimError(400, (err as Error).message, "invalidValue");
    }

    // Absent attributes are omitted by the mapper, so a PATCH that only
    // touches `active` leaves the rest of the profile alone. A custom mapping
    // writes only what the operations changed, and clears what they removed.
    const write = s.mapping
      ? mappedPatchToUser(s.mapping, current, patched, user)
      : writeFromResource(s, patched);
    await assertReplaceIsUnique(s, user, write);
    const { externalId, fields: userFields } = write;
    const willBlock = userFields.blocked === true && !user.blocked;
    await s.data.users.update(s.tenant_id, user.user_id, userFields);
    await upsertExternalId(s, user.user_id, externalId);
    if (willBlock) await revokeUserSessions(ctx, s.tenant_id, user.user_id);
    logScim(ctx, s, "SCIM user patched", user.user_id);

    const updated = await s.data.users.get(s.tenant_id, user.user_id);
    return scimJson(ctx, await toResource(s, updated!), 200);
  });

  // --- Delete ---
  app.delete("/Users/:id", async (ctx) => {
    const s = await resolveScim(ctx);
    const user = await loadUserInConnection(s, ctx.req.param("id"));
    if (!user) throw new ScimError(404, "User not found");

    // Deprovisioning must end the user's access immediately, exactly as
    // deactivation does — removing the row alone would leave live sessions and
    // refresh tokens behind.
    // Approve first, then clean up while the row still exists. A cleanup
    // failure remains retryable: the next DELETE can still find this user.
    const commitDeletion = await prepareUserDeletion(
      ctx,
      s.data,
      s.tenant_id,
      user.user_id,
    );
    if (!commitDeletion) throw new ScimError(404, "User not found");
    await revokeUserSessions(ctx, s.tenant_id, user.user_id);
    await s.data.scimExternalIds.remove(
      s.tenant_id,
      s.connection_id,
      user.user_id,
    );
    await commitDeletion();
    logScim(ctx, s, "SCIM user deleted", user.user_id);

    return ctx.body(null, 204);
  });

  // --- Groups ---
  app.get("/Groups", async (ctx) => {
    const s = requireGroups(await resolveScim(ctx));
    const startIndex = Math.max(
      1,
      parseInt(ctx.req.query("startIndex") ?? "1", 10) || 1,
    );
    const count = clampCount(
      parseInt(ctx.req.query("count") ?? String(DEFAULT_COUNT), 10) ||
        DEFAULT_COUNT,
    );
    return listGroupsResponse(
      ctx,
      s,
      ctx.req.query("filter"),
      startIndex,
      count,
      includesMembers(ctx.req.query("excludedAttributes")),
    );
  });

  app.post("/Groups/.search", async (ctx) => {
    const s = requireGroups(await resolveScim(ctx));
    const body = await ctx.req.json().catch(() => ({}));
    const startIndex = Math.max(1, Number(body.startIndex) || 1);
    const count = clampCount(
      Number(body.count ?? DEFAULT_COUNT) || DEFAULT_COUNT,
    );
    const excluded = Array.isArray(body.excludedAttributes)
      ? body.excludedAttributes.join(",")
      : typeof body.excludedAttributes === "string"
        ? body.excludedAttributes
        : undefined;
    return listGroupsResponse(
      ctx,
      s,
      typeof body.filter === "string" ? body.filter : undefined,
      startIndex,
      count,
      includesMembers(excluded),
    );
  });

  app.get("/Groups/:id", async (ctx) => {
    const s = requireGroups(await resolveScim(ctx));
    const group = await loadGroupInConnection(s, ctx.req.param("id"));
    return scimJson(
      ctx,
      await toGroupResource(
        s,
        group,
        includesMembers(ctx.req.query("excludedAttributes")),
      ),
      200,
    );
  });

  app.post("/Groups", async (ctx) => {
    const s = requireGroups(await resolveScim(ctx));
    const body: unknown = await ctx.req.json().catch(() => {
      throw new ScimError(400, "Invalid JSON body");
    });
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new ScimError(400, "Invalid JSON body");
    }
    const resource = Object.fromEntries(Object.entries(body));
    const name = parseDisplayName(scimAttr(resource, "displayName"));
    const externalId = parseExternalId(scimAttr(resource, "externalId"));
    const memberIds = parseMemberIds(scimAttr(resource, "members"));

    // Reject unknown members before the group exists, so a bad request does
    // not leave a group behind; an inline member list is created with the
    // group in one transaction. Large lists are checked row by row in the
    // background instead.
    const adds = planChanges([{ kind: "add", ids: memberIds }], undefined);
    let write: MemberWrite | null = null;
    if (adds.length > 0) {
      const inline =
        !supportsStaging(s.data) || adds.length <= INLINE_MEMBER_CHANGES;
      if (inline) await assertMembersInConnection(s, addedUserIds(adds));
      write = { mode: inline ? "inline" : "staged", changes: adds };
    }

    const group = await createGroupWithMembers(
      ctx,
      s,
      {
        type: "connection",
        name,
        connection_id: s.connection_id,
        ...(externalId ? { external_id: externalId } : {}),
      },
      write,
    );
    logScimGroup(ctx, s, "SCIM group provisioned", group.id);

    return scimJson(
      ctx,
      await toGroupResource(s, group, true),
      201,
      `${s.baseUrl}/Groups/${group.id}`,
    );
  });

  app.put("/Groups/:id", async (ctx) => {
    const s = requireGroups(await resolveScim(ctx));
    const group = await loadGroupInConnection(s, ctx.req.param("id"));
    const body: unknown = await ctx.req.json().catch(() => {
      throw new ScimError(400, "Invalid JSON body");
    });
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new ScimError(400, "Invalid JSON body");
    }
    const resource = Object.fromEntries(Object.entries(body));
    const name = parseDisplayName(scimAttr(resource, "displayName"));
    const externalId = parseExternalId(scimAttr(resource, "externalId"));
    const membersValue = scimAttr(resource, "members");
    // A PUT without `members` leaves the members alone rather than clearing
    // them, so a client renaming a group cannot drop its members by accident.
    const steps: MemberStep[] =
      membersValue === undefined
        ? []
        : [{ kind: "replace", ids: parseMemberIds(membersValue) }];
    const updates: GroupUpdate = {
      ...(name !== group.name ? { name } : {}),
      ...(externalId && externalId !== group.external_id
        ? { external_id: externalId }
        : {}),
    };

    // Everything that can reject the request runs before anything is written.
    await releaseBeforeRename(s, group.id, updates);
    await assertGroupAttributesFree(s, group.id, updates);
    const write = await planMemberSteps(s, group, steps);
    await updateGroupWithMembers(ctx, s, group, updates, write);
    logScimGroup(ctx, s, "SCIM group replaced", group.id);

    const updated = await loadGroupInConnection(s, group.id);
    return scimJson(ctx, await toGroupResource(s, updated, true), 200);
  });

  app.patch("/Groups/:id", async (ctx) => {
    const s = requireGroups(await resolveScim(ctx));
    const group = await loadGroupInConnection(s, ctx.req.param("id"));
    const body: unknown = await ctx.req.json().catch(() => {
      throw new ScimError(400, "Invalid JSON body");
    });
    const operations =
      typeof body === "object" && body !== null && !Array.isArray(body)
        ? scimAttr(Object.fromEntries(Object.entries(body)), "Operations")
        : undefined;
    const patch = parseGroupPatch(operations);

    const updates: GroupUpdate = {
      ...(patch.displayName !== undefined && patch.displayName !== group.name
        ? { name: patch.displayName }
        : {}),
      ...(patch.externalId !== undefined &&
      patch.externalId !== group.external_id
        ? { external_id: patch.externalId }
        : {}),
    };

    // Everything that can reject the request runs before anything is written.
    await releaseBeforeRename(s, group.id, updates);
    await assertGroupAttributesFree(s, group.id, updates);
    const write = await planMemberSteps(s, group, patch.memberSteps);
    await updateGroupWithMembers(ctx, s, group, updates, write);
    logScimGroup(ctx, s, "SCIM group patched", group.id);

    return ctx.body(null, 204);
  });

  app.delete("/Groups/:id", async (ctx) => {
    const s = requireGroups(await resolveScim(ctx));
    const group = await loadGroupInConnection(s, ctx.req.param("id"));
    if (supportsStaging(s.data)) {
      await cancelQueuedChanges(
        s,
        await unfinishedGroupOperations(s.data, s.tenant_id, group.id),
      );
    }
    if (!(await s.groups.remove(s.tenant_id, group.id))) {
      throw new ScimError(404, "Group not found");
    }
    logScimGroup(ctx, s, "SCIM group deleted", group.id);
    return ctx.body(null, 204);
  });

  return app;
}
