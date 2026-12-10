import { Context, MiddlewareHandler } from "hono";
import { Bindings, Variables } from "../types";
import { hashScimToken } from "../helpers/scim/mint-token";
import { ScimError } from "../helpers/scim/responses";
import { waitUntil } from "../helpers/wait-until";

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * The SCIM resource segment of the request: the one right after
 * `connections/<connection_id>`. Read by position, so a connection whose id
 * is itself `Groups` or `Users` does not change the resource.
 */
function scimResource(ctx: Context): string | undefined {
  const connectionId = ctx.req.param("connection_id");
  const segments = ctx.req.path.split("/");
  for (let i = 1; i < segments.length - 1; i++) {
    if (
      segments[i - 1] === "connections" &&
      decodeSegment(segments[i] ?? "") === connectionId
    ) {
      return segments[i + 1];
    }
  }
  return undefined;
}

/**
 * The scope a request needs, by verb and resource — the Auth0 SCIM token
 * scope vocabulary (`get:users`, `patch:groups`, …). `POST …/.search` is a
 * read, so it maps to `get:<resource>` rather than `post:<resource>`.
 * Discovery endpoints count as reads of users.
 */
function requiredScope(ctx: Context): string {
  const method = ctx.req.method.toUpperCase();
  const resource = scimResource(ctx) === "Groups" ? "groups" : "users";
  if (method === "POST" && ctx.req.path.endsWith("/.search")) {
    return `get:${resource}`;
  }
  switch (method) {
    case "POST":
      return `post:${resource}`;
    case "PUT":
      return `put:${resource}`;
    case "PATCH":
      return `patch:${resource}`;
    case "DELETE":
      return `delete:${resource}`;
    default:
      return `get:${resource}`;
  }
}

/**
 * Authenticates a `/scim/v2/connections/:connection_id` request with its SCIM
 * bearer token: hash the presented token, resolve it via `getByHash`, bind it
 * to the connection in the path, honour `valid_until` and the token's scopes,
 * and require a SCIM configuration on the connection. On success the token's
 * `last_used_at` is bumped. Tenant is already resolved by `tenantMiddleware`
 * upstream.
 *
 * Scopes are only enforced when the token carries them: a token minted without
 * scopes (the default, and what Auth0 treats as "all operations") can perform
 * any supported operation, while a scoped token is held to exactly what it was
 * granted.
 */
export const scimAuthMiddleware: MiddlewareHandler<{
  Bindings: Bindings;
  Variables: Variables;
}> = async (ctx, next) => {
  const tenant_id = ctx.var.tenant_id;
  if (!tenant_id) {
    throw new ScimError(401, "Unable to resolve tenant for SCIM request");
  }

  const connection_id = ctx.req.param("connection_id");
  if (!connection_id) {
    throw new ScimError(400, "Missing connection in SCIM path");
  }

  const { scimTokens, scimConfigurations } = ctx.env.data;
  if (!scimTokens || !scimConfigurations) {
    throw new ScimError(501, "SCIM is not supported by this deployment");
  }

  const authorization = ctx.req.header("authorization");
  const bearer = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!bearer) {
    throw new ScimError(401, "Missing or malformed bearer token");
  }

  const token_hash = await hashScimToken(bearer);
  const token = await scimTokens.getByHash(tenant_id, token_hash);
  // Bind the token to the connection in the path — a token minted for one
  // connection must not provision another.
  if (!token || token.connection_id !== connection_id) {
    throw new ScimError(401, "Invalid SCIM token");
  }
  if (token.valid_until) {
    // An unparseable `valid_until` yields NaN, and every NaN comparison is
    // false — so treat it as expired rather than as "never expires".
    const validUntil = new Date(token.valid_until).getTime();
    if (Number.isNaN(validUntil) || validUntil < Date.now()) {
      throw new ScimError(401, "SCIM token has expired");
    }
  }

  const scope = requiredScope(ctx);
  if (token.scopes.length > 0 && !token.scopes.includes(scope)) {
    throw new ScimError(403, `SCIM token is missing the "${scope}" scope`);
  }

  const configuration = await scimConfigurations.get(tenant_id, connection_id);
  if (!configuration) {
    throw new ScimError(404, "SCIM is not configured for this connection");
  }

  // Usage stamp for observability only; keep it off the request's critical
  // path now that the token is fully validated.
  waitUntil(
    ctx,
    scimTokens.markUsed(tenant_id, token.token_id, new Date().toISOString()),
  );

  await next();
};
