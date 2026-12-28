import { Context } from "hono";
import { redactSsoTicketPath } from "./sso-access-tickets";
import { redactTicketQuery } from "./self-service-tickets";
import {
  DataAdapters,
  LogInsert,
  LogType,
  AuditEventInsert,
  AuditCategory,
  RequestAuth,
  Strategy,
} from "@authhero/adapter-interfaces";
import { Variables, Bindings, RequestContext } from "../types";
import { ImpersonationContext } from "../types/Variables";
import { readLoginSessionData } from "../state-machines/login-session";
import { waitUntil } from "./wait-until";
import { instanceToJson } from "../utils/instance-to-json";
import { getConnectionInfo } from "./connection";
import { USER_TARGET_TYPES } from "./audit-target-types";
import { redactSessionTransferQuery } from "../utils/session-transfer-token";
import { impersonatorOf } from "../utils/jwt";

/**
 * Fields fully replaced with [REDACTED] in entity state and request bodies.
 *
 * Log stream sinks are an open record, so the credential each destination type
 * uses is listed here under both the snake_case and camelCase spellings Auth0
 * accepts — otherwise a stream's bearer token or API key rides along in the
 * audit event's entity state.
 */
const SENSITIVE_FIELDS = new Set([
  "password",
  "password_hash",
  "client_secret",
  "client_assertion",
  "code_verifier",
  "device_code",
  "user_code",
  "otp",
  "signing_keys",
  "credentials",
  "secrets",
  "encryption_key",
  "otp_secret",
  "http_authorization",
  "httpAuthorization",
  "datadog_api_key",
  "datadogApiKey",
  "splunk_token",
  "splunkToken",
  "aws_secret_access_key",
  "awsSecretAccessKey",
  "session_transfer_token",
  "admin_access_token",
  "admin_refresh_token",
  // Twilio: the tenant's `mfa.twilio` and an SMS connection's options.
  "auth_token",
  "twilio_token",
]);

/**
 * Fields masked tail-style (e.g. `******I8G`) in request bodies — matches the
 * way Auth0 surfaces authorization codes and refresh tokens in tenant logs so
 * operators can cross-reference an issued credential without exposing it.
 */
const TAIL_MASKED_FIELDS = new Set([
  "code",
  "refresh_token",
  "subject_token",
  "actor_token",
]);

function maskTail(value: string, visible = 3): string {
  if (value.length <= visible) return "*".repeat(value.length);
  return "*".repeat(value.length - visible) + value.slice(-visible);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

// A `[{ name, value }]` secrets list (actions store secrets this way) keeps
// its names, so an audit event still shows which secrets an entity carries.
// Any other shape, such as a `{ NAME: value }` map, is replaced whole.
function redactSecrets(value: unknown): unknown {
  if (!Array.isArray(value)) return "[REDACTED]";
  const names: Array<{ name: string }> = [];
  for (const item of value) {
    if (!isPlainObject(item) || typeof item.name !== "string") {
      return "[REDACTED]";
    }
    names.push({ name: item.name });
  }
  return names;
}

// Recurses into nested objects: several entities keep their credential one
// level down (a log stream's `sink.http_authorization`, for example), so a
// top-level-only sweep would let it through into the audit event.
//
// `tailMask` is only enabled for request bodies. TAIL_MASKED_FIELDS names the
// credentials an OAuth *request* carries, and those names collide with
// ordinary entity columns — an action's `code` is its source, not an
// authorization code, and masking it would reduce every action audit event to
// a row of asterisks. Entity state therefore gets full-redaction only.
function redactSensitiveFields(
  obj: Record<string, unknown> | undefined,
  tailMask = false,
): Record<string, unknown> | undefined {
  if (!obj) return undefined;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (SENSITIVE_FIELDS.has(key)) {
      result[key] = key === "secrets" ? redactSecrets(value) : "[REDACTED]";
    } else if (
      tailMask &&
      TAIL_MASKED_FIELDS.has(key) &&
      typeof value === "string"
    ) {
      result[key] = maskTail(value);
    } else if (isPlainObject(value)) {
      result[key] = redactSensitiveFields(value, tailMask);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/** Redact sensitive fields if the value is a plain object, otherwise return as-is */
function redactBody(body: unknown): unknown {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    return redactSensitiveFields(body as Record<string, unknown>, true);
  }
  return body;
}

export type LogParams = {
  type: LogType;
  description?: string;
  userId?: string;
  /**
   * Human-readable identifier for the subject user (email / phone / name).
   * Populates the legacy `user_name` field and the audit event's `actor.email`
   * when `ctx.var.username` is not set — useful for failure logs where the
   * route handler couldn't authenticate but the caller has resolved the user.
   */
  username?: string;
  /**
   * Identifier of the actor when it differs from the subject `userId`
   * (e.g. impersonation). When set, audit events attribute `actor.id` to
   * this value and `target.id` to `userId`, and the event is categorised as
   * `admin_action`.
   */
  actorUserId?: string;
  /**
   * Who acts as whom, when the event is part of an impersonation. Stored as
   * `details.impersonation`, and the impersonator becomes the audit event's
   * actor; `user_id` stays the user the event is about. Defaults to the
   * request's own impersonation, see {@link resolveImpersonation}.
   */
  impersonation?: ImpersonationContext;
  body?: unknown;
  strategy?: string;
  strategy_type?: string;
  connection?: string;
  /**
   * The id of the connection used (`con_…`). When omitted, `logMessage`
   * resolves it from the connection name via the (bundle-cached) tenant
   * connections list.
   */
  connection_id?: string;
  /**
   * Display name of the client. When omitted, `logMessage` resolves it from
   * `ctx.var.client_id`.
   */
  client_name?: string;
  audience?: string;
  scope?: string;
  /**
   * The login target — the RP's `redirect_uri` the authorization is completing
   * for. Recorded on the request block so a `Successful Login` (or other auth
   * event) can be attributed to a specific destination even when several flows
   * share one `client_id` (e.g. a browser SPA and a server-side OIDC plugin
   * both authorizing as the same client).
   */
  redirect_uri?: string;
  /**
   * The original `/authorize` URL of the login. Carried on the audit event
   * (and so to log streams) but not written to the log's `details`.
   */
  authorization_url?: string;
  /**
   * Response details to include in the log (for Management API operations)
   */
  response?: {
    statusCode: number;
    body?: unknown;
  };
  /**
   * When provided, replaces the auto-generated `{ request, response? }` details
   * object, except for verified caller attribution. Use this to store a compact,
   * pre-built details payload
   * (e.g. for webhook logs) that fits within storage limits (Analytics Engine
   * blob: 1024 bytes). `execution_id` is still merged on top when set — pass it
   * via its own field rather than inlining it here, or the request block is lost.
   */
  details?: Record<string, unknown>;
  /**
   * The action execution this event resulted from. Merged into `details` rather
   * than replacing it, so a login log keeps its request snapshot while still
   * linking to the execution (Auth0 reaches executions via the tenant logs).
   */
  execution_id?: string;
  /**
   * Extra troubleshooting fields (e.g. `session_cookie`, `private_browsing` on
   * a login log). Merged into `details` like `execution_id`, so the request
   * snapshot is kept. Keep it compact: Analytics Engine caps details at 1024
   * bytes.
   */
  diagnostics?: Record<string, unknown>;
  /**
   * The login session (the `state`) this event belongs to. Merged into
   * `details` so one login flow can be traced across /authorize, /u/* and
   * /samlp/* log entries. Defaults to `ctx.var.loginSession?.id` when the
   * request has resolved a login session.
   */
  login_session_id?: string;
  /**
   * If true, wait for the log to complete before returning.
   * If false (default), execute logging asynchronously in the background.
   * @default false
   */
  waitForCompletion?: boolean;
  /** Entity state before the mutation (for audit events) */
  beforeState?: Record<string, unknown>;
  /** Entity state after the mutation (for audit events) */
  afterState?: Record<string, unknown>;
  /** Entity type being mutated (e.g. 'user', 'client', 'connection') */
  targetType?: string;
  /** Entity ID being mutated */
  targetId?: string;
};

/**
 * The impersonation an event is part of: the caller's, the request's (a flow
 * that issues or refuses tokens sets it), the one the current login records,
 * or that of an access token with an `act` claim naming a user. An `act` that
 * names a client is an ordinary delegation, not an impersonation.
 */
function resolveImpersonation(
  ctx: RequestContext,
  params: LogParams,
): ImpersonationContext | undefined {
  const explicit = params.impersonation ?? ctx.var.impersonation;
  if (explicit) return explicit;

  const token = ctx.var.user;
  const impersonatorId = impersonatorOf(token?.act);
  if (token && impersonatorId) {
    return {
      impersonator: { user_id: impersonatorId },
      user: { user_id: token.sub },
    };
  }

  const record = readLoginSessionData(
    ctx.var.loginSession?.state_data,
  ).impersonation;
  return record
    ? { impersonator: record.impersonator, user: { user_id: record.user_id } }
    : undefined;
}

/** The affected user for the flat log's `user_id`: the target for user-scoped
 *  management operations, otherwise the subject/actor user. */
function subjectUserId(params: LogParams, ctx: RequestContext): string {
  if (
    params.targetType &&
    USER_TARGET_TYPES.has(params.targetType) &&
    params.targetId
  ) {
    return params.targetId;
  }
  return (
    params.userId ||
    (params.impersonation ?? ctx.var.impersonation)?.user.user_id ||
    ctx.var.user_id ||
    ctx.var.sessionAuth?.user?.user_id ||
    ""
  );
}

function computeDiff(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
): Record<string, { old: unknown; new: unknown }> | undefined {
  if (!before || !after) return undefined;
  const diff: Record<string, { old: unknown; new: unknown }> = {};
  const allKeys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of allKeys) {
    const oldVal = before[key];
    const newVal = after[key];
    if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) {
      diff[key] = { old: oldVal, new: newVal };
    }
  }
  return Object.keys(diff).length > 0 ? diff : undefined;
}

function inferCategory(ctx: RequestContext, params: LogParams): AuditCategory {
  // Admin action via management API (ctx.var.user_id is the admin)
  if (ctx.var.user_id) return "admin_action";
  // Admin-like action outside the management API (e.g. impersonation) where
  // the actor differs from the subject user
  if (params.actorUserId) return "admin_action";
  if (ctx.var.sessionAuth?.user) return "user_action";
  // User-initiated action (login, signup, password change) — params.userId identifies the acting user
  if (params.userId) return "user_action";
  // Client credentials flow
  if (ctx.var.client_id) return "api";
  return "system";
}

/**
 * Fields `logMessage` looks up when the caller didn't supply them, so every
 * log carries the same identifying data Auth0 puts on its tenant logs.
 */
type LogEnrichment = {
  connection_id: string;
  /** The resolved connection's canonical name. Differs from the requested name
   *  when it resolved case-insensitively or via the username-password fallback
   *  (e.g. the generic "Username-Password-Authentication" realm → "password"). */
  connection: string;
  client_name: string;
  user_name: string;
  /** The authenticated caller, as Auth0's `details.request.auth`. */
  request_auth?: RequestAuth;
  /** The caller's client id when the token is a client-credentials token that
   *  carries no `azp` (authhero mints those with `sub` = the client id). */
  caller_client_id?: string;
  /** Who acts as whom, with their emails when they could be resolved. */
  impersonation?: ImpersonationContext;
};

type UserLookup = (
  tenantId: string,
  userId: string,
) => ReturnType<DataAdapters["users"]["get"]>;

type CallerInfo = {
  request_auth?: RequestAuth;
  caller_client_id?: string;
};

/**
 * Describe the authenticated caller in `details.request.auth`, so an operation
 * records who made it even when the log's `user_id` names the target user.
 * Account screens supply a verified session snapshot; management requests
 * resolve the bearer-token caller the way Auth0 does.
 *
 * A token is treated as a client-credentials token when its subject looks
 * like a client (`…@clients`, `sub === azp`, a `gty` claim) or, failing that,
 * when the subject resolves to a client rather than a user. The caller may
 * belong to another tenant (e.g. a control-plane admin), so lookups use the
 * token's own `tenant_id`. Lookups that fail leave the name/email out.
 */
async function resolveCaller(
  ctx: RequestContext,
  tenantId: string,
  getUser: UserLookup,
): Promise<CallerInfo> {
  const token = ctx.var.user;
  if (!token?.sub) return { request_auth: ctx.var.sessionAuth };

  const scopes = token.scope ? token.scope.split(" ").filter(Boolean) : [];
  const credentials = {
    ...(typeof token.jti === "string" ? { jti: token.jti } : {}),
    ...(scopes.length ? { scopes } : {}),
  };
  const clientAuth: RequestAuth = { strategy: "jwt", credentials };
  const callerTenantId = token.tenant_id || tenantId;

  if (
    token.sub.endsWith("@clients") ||
    (token.azp && token.sub === token.azp) ||
    token.gty
  ) {
    return {
      request_auth: clientAuth,
      caller_client_id: token.azp || token.sub.replace(/@clients$/, ""),
    };
  }

  try {
    const user = await getUser(callerTenantId, token.sub);
    if (user) {
      return {
        request_auth: {
          user: {
            user_id: token.sub,
            ...(user.name ? { name: user.name } : {}),
            ...(user.email ? { email: user.email } : {}),
          },
          strategy: "jwt",
          credentials,
        },
      };
    }
    if (!token.azp) {
      const client = await ctx.env.data.clients.get(callerTenantId, token.sub);
      if (client) {
        return { request_auth: clientAuth, caller_client_id: token.sub };
      }
    }
  } catch {
    // Enrichment must never break log delivery.
  }

  return {
    request_auth: {
      user: { user_id: token.sub },
      strategy: "jwt",
      credentials,
    },
  };
}

/**
 * The connection to log. A request that acts for an impersonated user only
 * names one that the caller passed: the connection on the context is how the
 * impersonator signed in, not the user the entry is about.
 */
function logConnectionName(ctx: RequestContext, params: LogParams): string {
  return (
    params.connection ||
    (params.impersonation || ctx.var.impersonation
      ? ""
      : ctx.var.connection || "")
  );
}

/**
 * Resolve `connection_id`, `client_name` and `user_name` from the data layer
 * when the caller didn't pass them. All reads are keyed gets or the
 * parameterless connections list, so they're served from the per-request
 * client bundle when the request warmed it. Failures degrade to empty strings
 * — enrichment must never break log delivery.
 */
async function resolveLogEnrichment(
  ctx: RequestContext,
  tenantId: string,
  params: LogParams,
): Promise<LogEnrichment> {
  const impersonation = resolveImpersonation(ctx, params);
  const connectionName = logConnectionName(ctx, params);
  const clientId = ctx.var.client_id;
  // Resolve user_name for the same subject the flat log records as user_id —
  // the target for user-scoped management ops, otherwise the actor/subject.
  const subjectId = subjectUserId(params, ctx);
  const isUserTarget =
    !!params.targetType &&
    USER_TARGET_TYPES.has(params.targetType) &&
    !!params.targetId;

  // The caller and the subject are often the same user (e.g. a user acting on
  // their own account), so share one lookup per tenant/user pair.
  const userLookups = new Map<string, ReturnType<UserLookup>>();
  const getUser: UserLookup = (lookupTenantId, userId) => {
    const key = JSON.stringify([lookupTenantId, userId]);
    let lookup = userLookups.get(key);
    if (!lookup) {
      lookup = ctx.env.data.users.get(lookupTenantId, userId);
      userLookups.set(key, lookup);
    }
    return lookup;
  };

  const withEmail = async (user: { user_id: string; email?: string }) => {
    if (user.email) return user;
    const email = await getUser(tenantId, user.user_id)
      .then((it) => it?.email)
      .catch(() => undefined);
    return email ? { ...user, email } : user;
  };

  const [
    connectionInfo,
    client_name,
    user_name,
    caller,
    impersonator,
    impersonatedUser,
  ] = await Promise.all([
    (async () => {
      if (!connectionName) return undefined;
      return getConnectionInfo(ctx, tenantId, connectionName);
    })(),
    (async () => {
      if (params.client_name) return params.client_name;
      if (!clientId) return "";
      try {
        const client = await ctx.env.data.clients.get(tenantId, clientId);
        return client?.name || "";
      } catch {
        return "";
      }
    })(),
    (async () => {
      // ctx.var.username / params.username identify the *actor*, so only use
      // them when the subject is the actor. For user-scoped management ops the
      // subject is the target user — resolve its name from the data layer (or
      // omit it) rather than mislabelling it with the actor's name.
      if (!isUserTarget) {
        // While impersonating, ctx.var.username may name either user.
        const explicit =
          (impersonation ? undefined : ctx.var.username) || params.username;
        if (explicit) return explicit;
      }
      const sessionUser = ctx.var.sessionAuth?.user;
      if (subjectId && subjectId === sessionUser?.user_id) {
        return sessionUser.email || sessionUser.name || "";
      }
      if (!subjectId) return "";
      try {
        const user = await getUser(tenantId, subjectId);
        return user?.email || user?.phone_number || user?.name || "";
      } catch {
        return "";
      }
    })(),
    resolveCaller(ctx, tenantId, getUser),
    impersonation ? withEmail(impersonation.impersonator) : undefined,
    impersonation ? withEmail(impersonation.user) : undefined,
  ]);

  // Only correct the connection *name* when the request carried the generic
  // "Username-Password-Authentication" realm (pre-2026-07-07 sessions replay it
  // on every refresh-token exchange). Resolving it to the tenant's real
  // database connection name (e.g. "password") fixes the logged connection
  // without canonicalizing casing for every other connection.
  const connection =
    connectionName === Strategy.USERNAME_PASSWORD
      ? connectionInfo?.name || ""
      : "";

  return {
    connection_id: params.connection_id || connectionInfo?.id || "",
    connection,
    client_name,
    user_name,
    ...caller,
    ...(impersonator && impersonatedUser
      ? { impersonation: { impersonator, user: impersonatedUser } }
      : {}),
  };
}

/** Explicit param wins; otherwise fall back to the request's login session. */
function resolveLoginSessionId(
  ctx: RequestContext,
  params: LogParams,
): string | undefined {
  return params.login_session_id ?? ctx.var.loginSession?.id;
}

function buildAuditEvent(
  ctx: RequestContext,
  tenantId: string,
  params: LogParams,
  enrichment?: LogEnrichment,
): AuditEventInsert {
  const captureEntityState = ctx.env.outbox?.captureEntityState !== false;
  const loginSessionId = resolveLoginSessionId(ctx, params);
  const beforeState = captureEntityState
    ? redactSensitiveFields(params.beforeState)
    : undefined;
  const afterState = captureEntityState
    ? redactSensitiveFields(params.afterState)
    : undefined;

  // The enrichment's user_name was looked up for the log's subject (the target
  // for user-scoped ops, otherwise the actor/subject). Only surface it as the
  // actor's email when the subject is that same actor — never attribute a
  // target user's email to an admin actor.
  const subjectId = subjectUserId(params, ctx);
  const sessionUser = ctx.var.sessionAuth?.user;
  const impersonation =
    enrichment?.impersonation ?? resolveImpersonation(ctx, params);
  const actorId =
    impersonation?.impersonator.user_id ||
    ctx.var.user_id ||
    params.actorUserId ||
    sessionUser?.user_id ||
    params.userId;
  const actorEmailFallback =
    enrichment && subjectId && subjectId === actorId
      ? enrichment.user_name
      : undefined;

  return {
    tenant_id: tenantId,
    event_type: params.targetType
      ? `${params.targetType}.${inferOperationType(ctx.req.method)}`
      : params.type,
    log_type: params.type,
    description: params.description,
    category: impersonation ? "admin_action" : inferCategory(ctx, params),

    actor: {
      type:
        impersonation || ctx.var.user_id || params.actorUserId
          ? "admin"
          : sessionUser || params.userId
            ? "user"
            : ctx.var.client_id
              ? "client_credentials"
              : "system",
      id: actorId || undefined,
      email: impersonation
        ? impersonation.impersonator.email
        : ctx.var.username ||
          params.username ||
          (actorId === sessionUser?.user_id ? sessionUser?.email : undefined) ||
          actorEmailFallback ||
          undefined,
      org_id: ctx.var.organization_id || ctx.var.user?.org_id || undefined,
      org_name: ctx.var.org_name || ctx.var.user?.org_name || undefined,
      scopes: ctx.var.user?.scope ? ctx.var.user.scope.split(" ") : undefined,
      client_id: ctx.var.client_id || enrichment?.caller_client_id || undefined,
    },

    target: {
      type: params.targetType || "unknown",
      id:
        params.targetId ||
        params.userId ||
        (impersonation && !params.targetType ? subjectId : ctx.var.user_id) ||
        "",
      before: beforeState,
      after: afterState,
      diff: computeDiff(beforeState, afterState),
    },

    request: {
      method: ctx.req.method,
      path: redactSsoTicketPath(ctx.req.path),
      query: ctx.req.queries()
        ? redactTicketQuery(
            redactSessionTransferQuery(
              Object.fromEntries(
                Object.entries(ctx.req.queries()).map(([k, v]) => [
                  k,
                  Array.isArray(v) ? v.join(",") : v,
                ]),
              ),
            ),
          )
        : undefined,
      body: redactBody(params.body || ctx.var.body || undefined),
      ip: ctx.var.ip || "",
      user_agent: ctx.var.useragent || undefined,
      ...(params.redirect_uri ? { redirect_uri: params.redirect_uri } : {}),
      ...(params.authorization_url
        ? { authorization_url: params.authorization_url }
        : {}),
      ...(enrichment?.request_auth ? { auth: enrichment.request_auth } : {}),
    },

    response: params.response
      ? {
          status_code: params.response.statusCode,
          body: params.response.body,
        }
      : undefined,

    // Prefer the resolved connection name: enrichment.connection is only set
    // when the request carried the generic username-password realm and it
    // resolved to the tenant's real database connection (e.g. "password").
    // Fall back to the raw requested name in every other case.
    connection:
      enrichment?.connection || logConnectionName(ctx, params) || undefined,
    connection_id:
      params.connection_id || enrichment?.connection_id || undefined,
    client_name: params.client_name || enrichment?.client_name || undefined,
    strategy: params.strategy || undefined,
    strategy_type: params.strategy_type || undefined,
    audience: params.audience || undefined,
    scope: params.scope || undefined,

    hostname: ctx.var.host || "",
    is_mobile: false,
    auth0_client: ctx.var.auth0_client,
    ...(params.execution_id ? { execution_id: params.execution_id } : {}),
    ...(loginSessionId ? { login_session_id: loginSessionId } : {}),
    ...(impersonation || params.details || params.diagnostics
      ? {
          details: {
            // First, so it survives stores that cut long details short.
            ...(impersonation ? { impersonation } : {}),
            ...params.details,
            ...params.diagnostics,
          },
        }
      : {}),
    timestamp: new Date().toISOString(),
  };
}

function inferOperationType(method: string): string {
  switch (method) {
    case "POST":
      return "created";
    case "PATCH":
    case "PUT":
      return "updated";
    case "DELETE":
      return "deleted";
    default:
      return "accessed";
  }
}

export async function logMessage(
  ctx: RequestContext,
  tenantId: string,
  params: LogParams,
): Promise<void> {
  // Extract headers synchronously before any async operations
  // Must create a plain object copy because the Headers object may not be
  // accessible after the request context closes (e.g., in waitUntil)
  // Lowercase all keys for consistent access
  const headers: Record<string, string> = {};
  if (ctx.req.raw?.headers) {
    const rawHeaders = instanceToJson(ctx.req.raw.headers);
    for (const [key, value] of Object.entries(rawHeaders)) {
      headers[key.toLowerCase()] = value;
    }
  }

  // Outbox path: write rich AuditEvent to outbox (synchronously, within transaction)
  if (ctx.env.outbox?.enabled && ctx.env.data.outbox) {
    // Geo enrichment is deferred to the outbox relay/processor.
    // The IP is already captured in event.request.ip.
    // Identity enrichment (connection_id / client_name / user_name) happens
    // inside the promise so the push below stays synchronous.
    const outbox = ctx.env.data.outbox;
    const eventPromise = (async () => {
      const enrichment = await resolveLogEnrichment(ctx, tenantId, params);
      const event = buildAuditEvent(ctx, tenantId, params, enrichment);
      return outbox.create(tenantId, event);
    })();

    // Push the promise synchronously so even non-awaited logMessage calls
    // are captured by the outbox middleware's finally block.
    const existingPromises = ctx.var.outboxEventPromises || [];
    existingPromises.push(eventPromise);
    ctx.set("outboxEventPromises", existingPromises);
    return;
  }

  // Read synchronously: the context may be gone once waitUntil runs.
  const loginSessionId = resolveLoginSessionId(ctx, params);

  const createLogPromise = async () => {
    // Get geo information if adapter is available
    const [locationInfo, enrichment] = await Promise.all([
      (async (): Promise<LogInsert["location_info"]> => {
        if (!ctx.env.data.geo) return undefined;
        try {
          return (await ctx.env.data.geo.getGeoInfo(headers)) || undefined;
        } catch (error) {
          // Silently ignore geo lookup errors
          console.warn("Failed to get geo information:", error);
          return undefined;
        }
      })(),
      resolveLogEnrichment(ctx, tenantId, params),
    ]);

    const details = params.details
      ? { ...params.details }
      : {
          request: {
            method: ctx.req.method,
            path: redactSsoTicketPath(ctx.req.path),
            qs: redactTicketQuery(
              redactSessionTransferQuery(ctx.req.queries()),
            ),
            body: redactBody(params.body || ctx.var.body || ""),
            ...(params.redirect_uri
              ? { redirect_uri: params.redirect_uri }
              : {}),
          },
          ...(params.response && { response: params.response }),
        };
    // Custom details must not suppress the verified caller. Preserve any
    // custom request fields, but never let them override authentication.
    if (enrichment.request_auth) {
      details.request = {
        ...(isPlainObject(details.request) ? details.request : {}),
        auth: enrichment.request_auth,
      };
    }

    const log: LogInsert = {
      type: params.type,
      description: params.description || "",
      ip: ctx.var.ip,
      user_agent: ctx.var.useragent || "",
      auth0_client: ctx.var.auth0_client,
      date: new Date().toISOString(),
      details: {
        // First, so it survives stores that cut long details short.
        ...(enrichment.impersonation
          ? { impersonation: enrichment.impersonation }
          : {}),
        ...details,
        ...(params.execution_id ? { execution_id: params.execution_id } : {}),
        ...(loginSessionId ? { login_session_id: loginSessionId } : {}),
        ...params.diagnostics,
      },
      isMobile: false,
      client_id: ctx.var.client_id || enrichment.caller_client_id,
      client_name: enrichment.client_name,
      // For user-targeted management operations (e.g. "Delete a User"), record
      // the affected user as user_id — matching Auth0 — rather than the actor.
      user_id: subjectUserId(params, ctx),
      hostname: ctx.var.host || "",
      user_name: enrichment.user_name,
      connection_id: enrichment.connection_id,
      connection: enrichment.connection || logConnectionName(ctx, params),
      strategy: params.strategy || "",
      strategy_type: params.strategy_type || "",
      audience: params.audience || "",
      scope: params.scope || "",
      location_info: locationInfo,
    };

    // Persist the log message
    await ctx.env.data.logs.create(tenantId, log);
  };

  // If waitForCompletion is true, await the log creation
  if (params.waitForCompletion) {
    await createLogPromise();
  } else {
    // Otherwise, use waitUntil to execute in background without blocking
    waitUntil(ctx, createLogPromise());
  }
}

/**
 * Transactional variant of {@link logMessage}. Writes the audit event to the
 * outbox through the caller-provided `trxData` so the insert commits (or rolls
 * back) with the surrounding business write. Returns the event id so the
 * caller can hand it to the outbox middleware for destination delivery.
 *
 * Only intended for outbox-enabled deployments; callers should fall back to
 * `logMessage` when `ctx.env.outbox?.enabled` is false.
 */
export async function logMessageInTx(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  trxData: DataAdapters,
  tenantId: string,
  params: LogParams,
): Promise<string | undefined> {
  if (!ctx.env.outbox?.enabled || !trxData.outbox) return undefined;
  // Resolve identity enrichment (connection_id / client_name / user_name) the
  // same way logMessage does — otherwise connection_id and client_name are
  // silently dropped even though connection/client_id are present.
  const enrichment = await resolveLogEnrichment(ctx, tenantId, params);
  const event = buildAuditEvent(ctx, tenantId, params, enrichment);
  return trxData.outbox.create(tenantId, event);
}
