import { OpenAPIHono } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import { JSONHTTPException } from "../../errors/json-http-exception";
import { isUniqueConstraintError } from "../../errors/is-unique-constraint-error";
import {
  LogTypes,
  Group,
  GroupUpdate,
  ScimConfiguration,
  User,
  escapeLuceneValue,
} from "@authhero/adapter-interfaces";
import { AuthHeroConfig, Bindings, Variables } from "../../types";
import { tenantMiddleware } from "../../middlewares/tenant";
import { clientInfoMiddleware } from "../../middlewares/client-info";
import { useProvisioningStack } from "../../middlewares/provisioning-stack";
import { scimAuthMiddleware } from "../../middlewares/scim-auth";
import { logMessage } from "../../helpers/logging";
import { isSameIdentifier, normalizeEmail } from "../../utils/email";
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
  listAllMemberIds,
  listMemberIdsOfGroups,
  supportsStaging,
} from "../../helpers/scim/group-members";
import {
  ProvisioningContext,
  ProvisioningCtx as Ctx,
} from "../../helpers/provisioning/context";
import {
  deleteProvisionedUser,
  updateProvisionedUser,
  upsertExternalId,
} from "../../helpers/provisioning/users";
import {
  MemberWrite,
  ProvisioningGroupAdapters,
  addedUserIds,
  assertGroupAttributesFree,
  assertMembersInConnection,
  createGroupWithMembers,
  loadGroupInConnection,
  planChanges,
  planMemberSteps,
  releaseBeforeRename,
  removeConnectionGroup,
  requireGroups,
  updateGroupWithMembers,
} from "../../helpers/provisioning/groups";
import { getProviderFromConnection } from "../../strategies";

const MAX_LIST_SCAN = 1000;
const DEFAULT_COUNT = 100;
const EXTERNAL_ID_BATCH = 50;

// `q` values are Lucene-ish: spaces split tokens, ` OR ` is split out before
// quoting is even considered, and a `"` unbalances quoting. A value carrying
// any of those cannot be embedded in a `q` string without changing its
// meaning, so it takes the in-memory path instead.
const Q_SAFE_VALUE = /^[^\s"]+$/;

interface ScimContext extends ProvisioningContext {
  configuration: ScimConfiguration;
  /** The connection's custom attribute mapping; null for the default. */
  mapping: CompiledScimMapping | null;
  baseUrl: string;
}

type ScimGroupContext = ScimContext & ProvisioningGroupAdapters;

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
    const { users: matches } = await s.data.users.list(s.tenant_id, {
      page: 0,
      per_page: 10,
      include_totals: false,
      q: `${field}:${escapeLuceneValue(userName)} connection:${escapeLuceneValue(s.connection.name)}`,
    });
    const users = matches.filter((u) => isSameIdentifier(u[field], userName));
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
  return `connection:${escapeLuceneValue(s.connection.name)} -_exists_:linked_to`;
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
      await s.data.transaction(
        (trx) => trx.users.remove(s.tenant_id, user_id),
        { retryLockConflicts: true },
      );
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
  const members = withMembers
    ? await listMemberIdsOfGroups(
        s.data,
        s.tenant_id,
        groups.map((group) => group.id),
      )
    : undefined;
  const resources: ScimGroupResource[] = groups.map((group) =>
    groupToScimResource(group, s.baseUrl, members?.get(group.id)),
  );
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

  useProvisioningStack(app, config);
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

    await updateProvisionedUser(ctx, s, user, userFields, externalId);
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
    await updateProvisionedUser(ctx, s, user, userFields, externalId);
    logScim(ctx, s, "SCIM user patched", user.user_id);

    const updated = await s.data.users.get(s.tenant_id, user.user_id);
    return scimJson(ctx, await toResource(s, updated!), 200);
  });

  // --- Delete ---
  app.delete("/Users/:id", async (ctx) => {
    const s = await resolveScim(ctx);
    const user = await loadUserInConnection(s, ctx.req.param("id"));
    if (!user) throw new ScimError(404, "User not found");

    await deleteProvisionedUser(ctx, s, user.user_id);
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
    await removeConnectionGroup(s, group);
    logScimGroup(ctx, s, "SCIM group deleted", group.id);
    return ctx.body(null, 204);
  });

  return app;
}
