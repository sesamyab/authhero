import { HTTPException } from "hono/http-exception";
import {
  badRequest,
  conflict,
  managementValidationHook,
  notFound,
} from "../../errors/management-api-error";
import {
  providerUserId,
  stripProviderPrefix,
  userIdGenerate,
  userIdParse,
} from "../../utils/user-id";
import {
  buildFederatedUserId,
  matchesWithinConnection,
  userIdIncludesConnection,
} from "../../helpers/federated-user-id";
import { Bindings, Variables } from "../../types";
import {
  getAllUsersByEmail,
  getAllUsersByUsername,
  getUserByProvider,
  cascadeEmailToLinkedIdentities,
  findEmailConflict,
} from "../../helpers/users";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { querySchema } from "../../types/auth0/Query";
import { parseSort } from "../../utils/sort";
import { logMessage } from "../../helpers/logging";
import {
  revokeAccountSessions,
  revokeUserSessions,
} from "../../helpers/revoke-user-sessions";
import { prepareUserDeletion } from "../../hooks/user-deletion";
import { takeOverSyncBlock } from "../../helpers/directory-sync/provisioned-user";
import { revokeUserRefreshTokens } from "../../helpers/revoke-user-refresh-tokens";
import { invalidateRememberedBrowsers } from "../../authentication-flows/remember-browser";
import { hashPassword } from "../../helpers/password-policy";
import {
  Connection,
  Identity,
  LogTypes,
  Strategy,
  User,
  auth0UserResponseSchema,
  identitySchema,
  logSchema,
  refreshTokenSchema,
  sessionSchema,
  userInsertSchema,
  getConnectionIdentifierConfig,
  validateUsername,
  normalizeUsername,
  userPermissionWithDetailsListSchema,
  roleListSchema,
  organizationSchema,
  escapeLuceneValue,
} from "@authhero/adapter-interfaces";
import { getProviderFromConnection } from "../../strategies";
import {
  isDatabaseConnectionStrategy,
  isUsernamePasswordProvider,
  resolveUsernamePasswordProvider,
} from "../../utils/username-password-provider";
import { isStoredBuiltInConnection } from "../../helpers/built-in-connection-name";
import { getTenantBaseUrl } from "../../helpers/tenant-base-url";
import {
  isUserInConnectionScope,
  resolveDatabaseConnectionScope,
} from "../../helpers/database-connection-scope";
import { withDefaultPicture } from "../../helpers/avatar";

import { defineRoute } from "../../utils/define-route";
import { requireTenantId, withTotals, withNext, listResponse } from "./helpers";
import {
  groupListQuerySchema,
  groupResponseSchema,
  requireGroupAdapters,
  toGroupResponse,
} from "./groups";
import {
  getByUser_idEffectivePermissions,
  getByUser_idEffectiveRoles,
} from "./user-effective-authorization";
const IDENTITY_PICK_KEYS = [
  "email",
  "email_verified",
  "phone_number",
  "phone_verified",
  "username",
] as const;

function pickIdentity(user: Record<string, any>): Identity {
  const identity: Identity = {
    connection: user.connection,
    provider: user.provider,
    user_id: userIdParse(user.user_id)!,
    isSocial: user.is_social,
  };

  for (const key of IDENTITY_PICK_KEYS) {
    if (user[key] !== undefined && user[key] !== null) {
      identity[key] = user[key];
    }
  }

  return identity;
}

// `connections.get` resolves by id, but management-API callers routinely pass
// the connection *name* ("Username-Password-Authentication"). Fall back to a
// name lookup so username validation reads the tenant's configured length
// bounds rather than silently applying the 1-15 defaults.
async function getConnectionByIdOrName(
  data: Bindings["data"],
  tenantId: string,
  idOrName: string,
): Promise<Connection | null> {
  const byId = await data.connections.get(tenantId, idOrName);
  if (byId) return byId;

  const { connections } = await data.connections.list(tenantId, {
    page: 0,
    per_page: 1,
    include_totals: false,
    q: `name:${escapeLuceneValue(idOrName)}`,
  });
  return connections[0] ?? null;
}

// Fixed text, and the connection's name in the entry's `connection` field: log
// stores differ in what they can filter on, but all of them match these two.
const UNKNOWN_CONNECTION_LOG_DESCRIPTION =
  "User created with unknown connection";

// Auth0 parity: usernames are validated against the connection's own rules and
// rejected with a 400 rather than sanitized, and stored lowercased. Only
// database connections have a username in the Auth0 sense; on social/enterprise
// identities it is opaque IdP profile data and must pass through untouched.
async function validateAndNormalizeUsername(
  data: Bindings["data"],
  tenantId: string,
  username: string,
  connectionIdOrName: string | undefined,
): Promise<string> {
  const connectionRecord = connectionIdOrName
    ? await getConnectionByIdOrName(data, tenantId, connectionIdOrName)
    : null;
  const { usernameMinLength, usernameMaxLength } =
    getConnectionIdentifierConfig(connectionRecord);

  const error = validateUsername(username, {
    min: usernameMinLength,
    max: usernameMaxLength,
  });
  if (error) {
    throw new HTTPException(400, { message: error });
  }

  return normalizeUsername(username);
}

const usersWithTotalsSchema = withTotals({
  users: z.array(auth0UserResponseSchema),
});

// Checkpoint (keyset) pagination response: items plus an opaque cursor.
const usersWithNextSchema = z.object({
  users: z.array(auth0UserResponseSchema),
  next: z.string().optional().openapi({
    description: "Opaque cursor for the next page; absent on the last page.",
  }),
});

const sessionsWithTotalsSchema = withTotals({
  sessions: z.array(sessionSchema),
});

// Refresh tokens as returned by the management API, matching Auth0's
// RefreshToken response shape. Two groups of columns are dropped: the secret
// material (`token_lookup` / `token_hash`), which must never leave the
// database — an admin can revoke a token but must not be able to replay it —
// and the internal rotation bookkeeping (`family_id`, `rotated_to`,
// `rotated_at`), which has no Auth0 equivalent. zod strips unknown keys, so
// parsing through this schema is what enforces both.
const refreshTokenResponseSchema = refreshTokenSchema.omit({
  token_lookup: true,
  token_hash: true,
  family_id: true,
  rotated_to: true,
  rotated_at: true,
});
// `session_id` is deliberately NOT omitted: it is Auth0's field of the same
// name, and on rows minted from stage 2 of #1255 onward it is a straight
// passthrough rather than a lookup through the login session. Absent on older
// rows, which is the state Auth0 represents with a null.

const refreshTokensWithTotalsSchema = withTotals({
  tokens: z.array(refreshTokenResponseSchema),
});

// Auth0's native shape for this endpoint: checkpoint pagination only.
const refreshTokensWithNextSchema = z.object({
  tokens: z.array(refreshTokenResponseSchema),
  next: z.string().optional().openapi({
    description: "Opaque cursor for the next page; absent on the last page.",
  }),
});

const userRolesWithNextSchema = z.object({
  roles: roleListSchema,
  next: z.string().optional().openapi({
    description: "Opaque cursor for the next page; absent on the last page.",
  }),
});

const userPermissionsWithNextSchema = z.object({
  permissions: userPermissionWithDetailsListSchema,
  next: z.string().optional().openapi({
    description: "Opaque cursor for the next page; absent on the last page.",
  }),
});

const sessionsWithNextSchema = z.object({
  sessions: z.array(sessionSchema),
  next: z.string().optional().openapi({
    description: "Opaque cursor for the next page; absent on the last page.",
  }),
});

const logsWithNextSchema = z.object({
  logs: z.array(logSchema),
  next: z.string().optional().openapi({
    description: "Opaque cursor for the next page; absent on the last page.",
  }),
});

const logsWithTotalsSchema = withTotals({
  logs: z.array(logSchema),
});

const userOrganizationsWithTotalsSchema = withTotals({
  organizations: z.array(organizationSchema),
});

const userOrganizationsWithNextSchema = z.object({
  organizations: z.array(organizationSchema),
  next: z.string().optional().openapi({
    description: "Opaque cursor for the next page; absent on the last page.",
  }),
});

// Slim projection of a Client suitable for end-user "connected apps" UIs.
// Excludes secrets and internal config; surfaces enough for revocation
// and display.
const connectedClientSchema = z.object({
  client_id: z.string(),
  name: z.string(),
  logo_uri: z.string().optional(),
  registration_type: z.enum(["manual", "open_dcr", "iat_dcr"]).optional(),
  registration_metadata: z.record(z.string(), z.any()).optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});

const connectedClientsWithTotalsSchema = withTotals({
  connected_clients: z.array(connectedClientSchema),
});

const connectedClientsWithNextSchema = z.object({
  connected_clients: z.array(connectedClientSchema),
  next: z.string().optional().openapi({
    description: "Opaque cursor for the next page; absent on the last page.",
  }),
});
const getRoot = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "get",
    path: "/",
    request: {
      query: querySchema,
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },

    security: [
      {
        Bearer: ["read:users", "auth:read"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              z.array(auth0UserResponseSchema),
              usersWithTotalsSchema,
              usersWithNextSchema,
            ]),
          },
        },
        description: "List of users",
      },
    },
  }),
  handler: async (ctx) => {
    const { page, per_page, include_totals, sort, q, from, take } =
      ctx.req.valid("query");
    const tenantId = requireTenantId(ctx);
    // Default avatars are served on any host; use the tenant's own.
    const issuer = (
      await getTenantBaseUrl(ctx, tenantId, { fallback: "issuer" })
    ).url;

    // ugly hardcoded switch for now!
    if (q?.includes("identities.profileData.email")) {
      // assuming no other query params here... could be stricter
      const linkedAccountEmail = q.split("=")[1] ?? "";
      const results = await ctx.env.data.users.list(tenantId, {
        page,
        per_page,
        include_totals,
        q: `email:${escapeLuceneValue(linkedAccountEmail)}`,
      });

      // we want to ignore unlinked accounts
      const linkedAccounts = results.users.filter((u) => u.linked_to);

      // Assuming there is only one result here. Not very defensive programming!
      const [linkedAccount] = linkedAccounts;
      if (!linkedAccount) {
        // Keyset callers expect the { users, next } shape even here.
        if (from !== undefined || take !== undefined) {
          return ctx.json(usersWithNextSchema.parse({ users: [] }));
        }
        return ctx.json([]);
      }

      // get primary account
      const primaryAccount = await ctx.env.data.users.get(
        tenantId,
        // we know linked_to is truthy here but typescript cannot read .filter() logic above
        // possible to fix!
        linkedAccount.linked_to!,
      );

      if (!primaryAccount) {
        throw new HTTPException(500, {
          message: "Primary account not found",
        });
      }

      const primaryUser = auth0UserResponseSchema.parse(
        withDefaultPicture(primaryAccount, issuer),
      );
      // Keyset callers expect the { users, next } shape; a single primary
      // user is always the full result, so no next cursor.
      if (from !== undefined || take !== undefined) {
        return ctx.json(usersWithNextSchema.parse({ users: [primaryUser] }));
      }
      return ctx.json([primaryUser]);
    }

    // Filter out linked users
    const query: string[] = ["-_exists_:linked_to"];
    if (q) {
      query.push(q);
    }

    const result = await ctx.env.data.users.list(tenantId, {
      page,
      per_page,
      include_totals,
      sort: parseSort(sort),
      q: query.join(" "),
      from,
      take,
    });

    const primarySqlUsers = result.users
      .filter((user) => !user.linked_to)
      .map((user) => withDefaultPicture(user, issuer));

    // Keyset (checkpoint) pagination: return the { items, next } shape so
    // callers can page past the first page via the opaque cursor. A superset
    // of Auth0, which only offers offset (capped at 1000 results) on /users.
    if (from !== undefined || take !== undefined) {
      return ctx.json(
        usersWithNextSchema.parse({
          users: primarySqlUsers,
          next: result.next,
        }),
      );
    }

    if (include_totals) {
      return ctx.json(
        usersWithTotalsSchema.parse({
          users: primarySqlUsers,
          start: result.start,
          limit: result.limit,
          length: primarySqlUsers.length,
          total: result.length,
        }),
      );
    }

    return ctx.json(z.array(auth0UserResponseSchema).parse(primarySqlUsers));
  },
});

const getByUser_id = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "get",
    path: "/{user_id}",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        user_id: z.string(),
      }),
    },

    security: [
      {
        Bearer: ["read:users", "auth:read"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: auth0UserResponseSchema,
          },
        },
        description: "List of users",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const tenantId = requireTenantId(ctx);

    const user = await ctx.env.data.users.get(tenantId, user_id);

    if (!user) {
      throw notFound.user();
    }

    if (user.linked_to) {
      if (ctx.var.prefer?.has("include-linked")) {
        ctx.var.prefer.applied("include-linked");
      } else {
        throw notFound.user();
      }
    }

    return ctx.json(
      auth0UserResponseSchema.parse(
        withDefaultPicture(
          user,
          (await getTenantBaseUrl(ctx, tenantId, { fallback: "issuer" })).url,
        ),
      ),
    );
  },
});

const deleteByUser_id = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "delete",
    path: "/{user_id}",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        user_id: z.string(),
      }),
    },
    security: [
      {
        Bearer: ["delete:users", "auth:write"],
      },
    ],
    responses: {
      204: {
        description: "Status",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const tenantId = requireTenantId(ctx);

    const userToDelete = await ctx.env.data.users.get(tenantId, user_id);

    // Auth0 answers 204 for a missing user. Return before remove() so no
    // deletion hooks or logs fire.
    if (!userToDelete) {
      return ctx.body(null, 204);
    }

    // Approve the deletion (pre-deletion hooks may cancel it) before ending
    // anything, then end the sessions and refresh tokens of the user and its
    // linked identities (which the deletion leaves standalone) — notifying
    // the sessions' clients through back-channel logout — while the user row
    // still exists, so a failed cleanup leaves the delete retryable.
    const commitDeletion = await prepareUserDeletion(
      ctx,
      ctx.env.data,
      tenantId,
      user_id,
    );
    if (!commitDeletion) {
      return ctx.body(null, 204);
    }
    await revokeAccountSessions(ctx, tenantId, user_id);
    const result = await commitDeletion();

    if (!result) {
      return ctx.body(null, 204);
    }

    // Log the Management API operation
    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Delete a User",
      beforeState: userToDelete ?? undefined,
      targetType: "user",
      targetId: user_id,
      response: {
        statusCode: 204,
        body: {},
      },
    });

    return ctx.body(null, 204);
  },
});

const postRoot = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "post",
    path: "/",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        required: true,
        content: {
          "application/json": {
            schema: userInsertSchema.extend({
              password: z.string().optional(),
              user_id: z.string().optional().openapi({
                description:
                  "The id of the new user, without the provider prefix. On oidc, okta, oauth2 and samlp connections it is stored as `{provider}|{connection}|{id}`, the id a login through the connection gives. An id that already starts with `{connection}|` is taken as that full form and is not prefixed again.",
              }),
            }),
          },
        },
      },
    },
    security: [
      {
        Bearer: ["create:users", "auth:write"],
      },
    ],
    responses: {
      201: {
        content: {
          "application/json": {
            schema: auth0UserResponseSchema,
          },
        },
        description: "Status",
      },
    },
  }),
  handler: async (ctx) => {
    const body = ctx.req.valid("json");
    ctx.set("body", body);
    const tenantId = requireTenantId(ctx);

    // As for instance verify_email is not persisted, we need to remove it from the body
    const {
      email,
      phone_number,
      name,
      linked_to,
      email_verified,
      provider: providedProvider,
      connection,
      password,
      // Pulled out so they don't leak through ...profileFields below:
      //   user_id/provider are re-derived, verify_email is never persisted,
      //   last_ip/is_social/last_login are set by the server, and
      //   registration_completed_at is an internal self-healing flag callers
      //   must not be able to spoof.
      user_id: _providedUserId,
      verify_email: _verifyEmail,
      last_ip: _lastIp,
      is_social: _isSocial,
      last_login: _lastLogin,
      registration_completed_at: _registrationCompletedAt,
      // Everything else on userInsertSchema (given_name, family_name,
      // nickname, picture, app_metadata, user_metadata, address, birthdate,
      // etc.) is forwarded verbatim so it is actually persisted instead of
      // being silently dropped.
      ...profileFields
    } = body;

    // Look up the connection to derive the provider. Auth0 callers name the
    // connection; older callers pass its id. Accept both.
    const connectionRecord = await getConnectionByIdOrName(
      ctx.env.data,
      tenantId,
      connection,
    );

    // Auth0 refuses a connection that doesn't exist. AuthHero accepts it, for
    // user migrations, unless the tenant opted in to the check. The log entry
    // below is marked by the same condition, so it lists what the flag refuses.
    const isUnknownConnection =
      !connectionRecord &&
      !(await isStoredBuiltInConnection(
        ctx.env.data.connections,
        tenantId,
        connection,
      ));
    if (isUnknownConnection) {
      const tenant = await ctx.env.data.tenants.get(tenantId);
      if (tenant?.flags?.reject_unknown_user_connections === true) {
        throw badRequest.connection();
      }
    }

    // Database (username/password) users get the tenant's configured
    // username-password provider — never the connection's strategy field,
    // which legacy tenants persist as the "auth2" provider literal, and
    // never a caller-supplied "auth2". The lookup above is by connection
    // id, so also classify by connection name / provider for tenants whose
    // password connection has a generated id.
    const isDatabaseUser = connectionRecord
      ? isDatabaseConnectionStrategy(connectionRecord.strategy)
      : connection === Strategy.USERNAME_PASSWORD ||
        isUsernamePasswordProvider(providedProvider);

    // Derive provider from connection, or use provided provider for migration
    const provider = isDatabaseUser
      ? await resolveUsernamePasswordProvider(ctx.env, tenantId)
      : connectionRecord
        ? getProviderFromConnection(connectionRecord)
        : providedProvider || connection;

    // Users of database connections and of connections whose logins only
    // match users of the connection (oidc, okta, oauth2, samlp, waad) are
    // identified within their connection, so they store the connection's
    // name, as Auth0 does, even when the caller passed the id. Other
    // connections keep the value as passed: passwordless and social rows are
    // matched on those literals elsewhere.
    const idIncludesConnection =
      !isDatabaseUser &&
      !!connectionRecord &&
      userIdIncludesConnection(connectionRecord.strategy);
    const withinConnection =
      !isDatabaseUser &&
      !!connectionRecord &&
      matchesWithinConnection(connectionRecord.strategy);
    const userConnection =
      (isDatabaseUser || withinConnection) && connectionRecord
        ? connectionRecord.name
        : connection;

    // Only database connections carry an Auth0-style username; elsewhere the
    // field is IdP profile data and is forwarded verbatim.
    const username =
      isDatabaseUser && typeof body.username === "string"
        ? await validateAndNormalizeUsername(
            ctx.env.data,
            tenantId,
            body.username,
            userConnection,
          )
        : body.username;

    // Avoid double-prefixing if the client sends a provider-prefixed id. Only
    // a leading `provider|` is removed — a bare enterprise id carries pipes of
    // its own, and splitting on those would store a different id than asked for.
    //
    // For oidc, okta, oauth2 and samlp the id is the one a login on the
    // connection gives: `{provider}|{connection}|{id}`. An id that already
    // starts with `{connection}|` is taken as that full form and is not
    // prefixed again (see the user_id description on this route).
    const rawUserId = body["user_id"];
    const idPart = rawUserId
      ? stripProviderPrefix(rawUserId, provider)
      : userIdGenerate();
    const user_id =
      idIncludesConnection &&
      connectionRecord &&
      !idPart.startsWith(`${connectionRecord.name}|`)
        ? buildFederatedUserId(connectionRecord, idPart)
        : providerUserId(provider, idPart);

    // Database users are unique by email and by username within their
    // connection, as in Auth0. Every database connection shares the
    // username-password provider, so the lookup is scoped to the connection
    // (#1702); the provider-scoped unique index still rejects a duplicate in
    // another database connection until #1704 moves it to connections.
    if (isDatabaseUser) {
      const connectionScope = await resolveDatabaseConnectionScope(
        ctx.env.data.connections,
        tenantId,
        userConnection,
      );
      for (const identifier of [email, username]) {
        if (typeof identifier !== "string" || !identifier) continue;
        const existingUser = await getUserByProvider({
          userAdapter: ctx.env.data.users,
          tenant_id: tenantId,
          username: identifier,
          provider,
          connection: connectionScope,
        });
        if (existingUser) {
          throw conflict.userExists();
        }
      }
    }

    // A phone number only *identifies* a user on the passwordless `sms`
    // connection, so uniqueness is enforced here (Auth0-style, at lookup)
    // rather than by a database constraint spanning every provider — for
    // non-sms providers the phone is ordinary profile data that people
    // legitimately share (see #1162).
    //
    // This uses the same lookup as the login flow's getOrCreateUserByProvider
    // but *deliberately* differs in outcome: login resolves to the existing
    // user, management create 409s. Creating a user here is an explicit
    // administrative act, often scripted in bulk, so silently returning a
    // user_id the caller did not create would hide a merge. The split is
    // intentional, not an oversight — see #1166.
    if (provider === "sms" && phone_number) {
      const existingSmsUser = await getUserByProvider({
        userAdapter: ctx.env.data.users,
        tenant_id: tenantId,
        username: phone_number,
        provider: "sms",
      });

      if (existingSmsUser) {
        throw conflict.userExists();
      }
    }

    try {
      // Hash password if provided for atomic creation
      let passwordData: { hash: string; algorithm: string } | undefined;
      if (password) {
        passwordData = await hashPassword(password);
      }

      // ctx.env.data is already wrapped with hooks by the management API middleware,
      // so we can use it directly to enable automatic account linking
      const userToCreate = {
        // Forward the remaining validated profile fields first; the explicit
        // keys below take precedence over anything with the same name.
        ...profileFields,
        email,
        ...(username !== undefined && { username }),
        user_id,
        name: name || email || phone_number,
        phone_number,
        provider,
        connection: userConnection,
        linked_to: linked_to ?? undefined,
        email_verified: email_verified || false,
        last_ip: "",
        is_social: false,
        last_login: new Date().toISOString(),
        // Include password for atomic user+password creation in a single transaction
        // The password is stored on the NEWLY CREATED user (user_id), which is correct
        // even if automatic account linking returns a different primary user
        ...(passwordData && { password: passwordData }),
      };

      // Create the user - this may trigger account linking
      // Password (if provided) is created atomically in the same transaction
      const result = await ctx.env.data.users.create(tenantId, userToCreate);

      ctx.set("user_id", result.user_id);

      await logMessage(ctx, tenantId, {
        type: LogTypes.SUCCESS_API_OPERATION,
        description: isUnknownConnection
          ? UNKNOWN_CONNECTION_LOG_DESCRIPTION
          : "User created",
        ...(isUnknownConnection && { connection }),
        afterState: result,
        targetType: "user",
        targetId: result.user_id,
      });

      // Build response with identities
      // If linking occurred, result will be the primary user with identities populated
      const userResponse = result.identities
        ? result
        : {
            ...result,
            identities: [pickIdentity(result)],
          };

      return ctx.json(
        auth0UserResponseSchema.parse(
          withDefaultPicture(
            userResponse,
            (await getTenantBaseUrl(ctx, tenantId, { fallback: "issuer" })).url,
          ),
        ),
        {
          status: 201,
        },
      );
    } catch (err: unknown) {
      // A unique-index violation: the adapter throws a plain HTTPException
      // ("User already exists"), the registration hook a JSON one when it
      // loses the commit. Either way the caller gets Auth0's 409 body. No
      // other 409 is expected from users.create; if one is added, map it here.
      if (err instanceof HTTPException && err.status === 409) {
        throw conflict.userExists();
      }
      throw err;
    }
  },
});

const patchByUser_id = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "patch",
    path: "/{user_id}",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: userInsertSchema
              .extend({
                verify_email: z.boolean(),
                password: z.string(),
                user_id: z.string().openapi({
                  description:
                    "Ignored when it is the id in the path, so a whole user record can be sent back. A user's id cannot be changed: any other value gives a 400.",
                }),
                provider: z.string().openapi({
                  description:
                    "Ignored when it is the user's provider, or that of the identity picked with `connection`. A user's provider cannot be changed: any other value gives a 400.",
                }),
                // PATCH is pass-through: a field the caller omits must stay
                // untouched. `userInsertSchema` gives these create-time
                // defaults (`email_verified: false`, metadata `{}`), and
                // `.partial()` does NOT strip a `.default()` — so without
                // overriding them here, omitting the field would silently reset
                // `email_verified` to false (locking out enforced-verification
                // clients after any edit) and wipe `app_metadata`/
                // `user_metadata` on every update.
                email_verified: z.boolean(),
                app_metadata: z.any(),
                user_metadata: z.any(),
              })
              .partial(),
          },
        },
      },
      params: z.object({
        user_id: z.string(),
      }),
    },
    security: [
      {
        Bearer: ["update:users", "auth:write"],
      },
    ],
    responses: {
      200: {
        description: "Status",
      },
    },
  }),
  handler: async (ctx) => {
    const { data } = ctx.env;
    const body = ctx.req.valid("json");
    const { user_id } = ctx.req.valid("param");
    const tenantId = requireTenantId(ctx);

    // verify_email is not persisted, connection is used to target a specific
    // identity. user_id and provider are not updatable fields, so they are
    // never passed on to the adapter; clients that send the whole record back
    // include them.
    const {
      verify_email,
      password,
      connection,
      user_id: bodyUserId,
      provider: bodyProvider,
      ...userFields
    } = body;
    if (bodyUserId !== undefined && bodyUserId !== user_id) {
      throw badRequest.userIdChange();
    }

    const userToPatch = await data.users.get(tenantId, user_id);

    if (!userToPatch) {
      throw notFound.user();
    }

    if (userToPatch.linked_to) {
      throw notFound.user();
    }

    // If a connection is specified, we need to find the user with that connection
    // This could be the primary user itself or a linked secondary user
    let targetUserId = user_id;
    let targetUser = userToPatch;

    // A named database connection, or the generic
    // Username-Password-Authentication name. Its identities are matched by
    // the username-password provider within the connection's scope (#1705):
    // a tenant's database connections all share that provider.
    const namedConnection = connection
      ? await getConnectionByIdOrName(data, tenantId, connection)
      : null;
    const isPasswordConnection =
      connection === Strategy.USERNAME_PASSWORD ||
      isDatabaseConnectionStrategy(namedConnection?.strategy);
    const passwordConnectionScope = isPasswordConnection
      ? await resolveDatabaseConnectionScope(
          data.connections,
          tenantId,
          namedConnection?.name ?? connection,
        )
      : undefined;

    if (connection) {
      // Passwords are only stored against users created by the native
      // username-password provider (auth2). When an Auth0-imported user
      // shares the Username-Password-Authentication connection with a
      // linked auth2 user, we must target the auth2 one so the password
      // row is readable by the login flow (which looks up by provider).
      const matchesTarget = (u: { connection?: string; provider?: string }) =>
        isPasswordConnection
          ? isUsernamePasswordProvider(u.provider) &&
            isUserInConnectionScope(u, passwordConnectionScope)
          : u.connection === connection;

      let linkedUsersPage: { users: User[] } | undefined;
      const listLinkedUsers = async () => {
        linkedUsersPage ??= await data.users.list(tenantId, {
          page: 0,
          per_page: 100,
          include_totals: false,
          q: `linked_to:${escapeLuceneValue(user_id)}`,
        });
        return linkedUsersPage.users;
      };

      // With several database connections, an identity stored exactly in the
      // named connection wins over an unattributed legacy row that is merely
      // in scope, the same rule the login lookups apply (#1702). Otherwise the
      // write could land on a legacy secondary that a login scoped to this
      // connection never reads. auth2 first among exact matches, as there.
      let exactMatch: User | undefined;
      if (passwordConnectionScope) {
        const cluster = [userToPatch, ...(await listLinkedUsers())];
        const exact = cluster.filter(
          (u) =>
            isUsernamePasswordProvider(u.provider) &&
            u.connection === passwordConnectionScope.name,
        );
        exactMatch = exact.find((u) => u.provider === "auth2") ?? exact[0];
      }

      // Without an exact match, prefer an in-scope "auth2" identity of the
      // cluster, the primary first, whatever the primary's provider: login
      // reads the auth2 row first (see getUsernamePasswordUser), so the bcrypt
      // password must land there. An auth2 primary stays the target.
      const auth2Identity =
        !exactMatch && isPasswordConnection
          ? [userToPatch, ...(await listLinkedUsers())].find(
              (u) => u.provider === "auth2" && matchesTarget(u),
            )
          : undefined;

      if (exactMatch) {
        targetUserId = exactMatch.user_id;
        targetUser = exactMatch;
      } else if (auth2Identity) {
        targetUserId = auth2Identity.user_id;
        targetUser = auth2Identity;
      } else if (matchesTarget(userToPatch)) {
        // Target is the primary user
        targetUserId = user_id;
        targetUser = userToPatch;
      } else {
        // Look for a linked user with this connection
        const linkedUserWithConnection = (await listLinkedUsers()).find(
          matchesTarget,
        );

        if (!linkedUserWithConnection) {
          throw notFound.identity();
        }

        targetUserId = linkedUserWithConnection.user_id;
        targetUser = linkedUserWithConnection;
      }
    }

    // A whole record sent back carries the primary's provider, also when
    // `connection` picks another identity, so either one counts as unchanged.
    if (
      bodyProvider !== undefined &&
      bodyProvider !== targetUser.provider &&
      bodyProvider !== userToPatch.provider
    ) {
      throw badRequest.providerChange();
    }

    // Same Auth0-parity username rules as create, applied against the identity
    // actually being patched. `isUsernamePasswordProvider` (not the body's
    // `connection`) decides, so patching a social identity leaves its IdP
    // username alone.
    if (
      typeof userFields.username === "string" &&
      isUsernamePasswordProvider(targetUser.provider)
    ) {
      userFields.username = await validateAndNormalizeUsername(
        ctx.env.data,
        tenantId,
        userFields.username,
        connection ?? targetUser.connection,
      );
    }

    // Uniqueness of email and username is checked within the target's own
    // connection. With several database connections in the tenant, "own
    // connection" follows the scope the login lookups use (#1702).
    const targetConnectionScope = isUsernamePasswordProvider(
      targetUser.provider,
    )
      ? await resolveDatabaseConnectionScope(
          data.connections,
          tenantId,
          targetUser.connection,
        )
      : undefined;

    // Check if the email is being changed to an existing email of another user
    if (userFields.email && userFields.email !== targetUser.email) {
      // Every page: the predicate below filters candidates, so a truncated
      // first page could hide the row that actually conflicts.
      const existingUsers = await getAllUsersByEmail(
        ctx.env.data.users,
        tenantId,
        userFields.email,
      );

      // Only a row that would compete for the same *login identifier* blocks the
      // change: same connection, and not a member of this user's own linked
      // cluster. See findEmailConflict.
      if (
        findEmailConflict({
          candidates: existingUsers,
          target: { ...targetUser, user_id: targetUserId },
          clusterRootId: user_id,
          connectionScope: targetConnectionScope,
        })
      ) {
        throw conflict.other(
          "Another user with the same email address already exists.",
        );
      }
    }

    // Same rule for a username change. Without it a taken username in the
    // same provider reaches the unique index and fails as a 500.
    if (
      typeof userFields.username === "string" &&
      userFields.username &&
      userFields.username !== targetUser.username
    ) {
      const existingUsers = await getAllUsersByUsername(
        ctx.env.data.users,
        tenantId,
        userFields.username,
      );
      if (
        findEmailConflict({
          candidates: existingUsers,
          target: { ...targetUser, user_id: targetUserId },
          clusterRootId: user_id,
          connectionScope: targetConnectionScope,
        })
      ) {
        throw conflict.userExists();
      }
    }

    // A phone number only *identifies* a user on the passwordless `sms`
    // connection, so uniqueness is enforced only for sms users — mirroring the
    // create path above and Auth0. For every other provider the phone is
    // ordinary profile data that people legitimately share (see #1162), and an
    // unscoped check 409s on the placeholder numbers non-sms users carry.
    if (
      targetUser.provider === "sms" &&
      userFields.phone_number &&
      userFields.phone_number !== targetUser.phone_number
    ) {
      const existingSmsUser = await getUserByProvider({
        userAdapter: data.users,
        tenant_id: tenantId,
        username: userFields.phone_number,
        provider: "sms",
      });

      if (existingSmsUser && existingSmsUser.user_id !== targetUserId) {
        throw conflict.other(
          "Another user with the same phone number already exists.",
        );
      }
    }

    // `blocked` is a cluster-level flag: login and refresh-token checks read
    // the resolved primary, so a block written onto a linked identity (when
    // `connection` targets one) would silently not block anything. Apply it to
    // the cluster root; every other field stays on the targeted identity.
    const { blocked, ...identityFields } = userFields;
    const blockOnRoot = blocked !== undefined && targetUserId !== user_id;

    if (!blockOnRoot) {
      await ctx.env.data.users.update(tenantId, targetUserId, userFields);
    } else {
      if (Object.keys(identityFields).length > 0) {
        await ctx.env.data.users.update(tenantId, targetUserId, identityFields);
      }
      await ctx.env.data.users.update(tenantId, user_id, { blocked });
    }

    // Blocking a user terminates their sessions and refresh tokens (Auth0
    // parity). Only fire on the transition into blocked, against the cluster
    // root — and judged by the root's prior state, since that is where the
    // flag lives — so a no-op re-block doesn't churn revocations.
    if (blocked === true && !userToPatch.blocked) {
      await revokeUserSessions(ctx, tenantId, user_id);
    }
    // Also when directory sync had blocked the user already: the sync lifts
    // only its own blocks.
    if (blocked === true) {
      await takeOverSyncBlock(ctx.env.data, tenantId, userToPatch);
    }

    // Keep a merged user's login email consistent: when the email of one
    // email-identified identity changes, propagate it to the cluster's other
    // email-identified identities (username-password / passwordless-email) so a
    // linked password account isn't left logging in with the old address. sms
    // and social identifiers are never rewritten. `user_id` is the cluster root
    // (patching a secondary is rejected with 404 above). See
    // cascadeEmailToLinkedIdentities.
    if (userFields.email && userFields.email !== targetUser.email) {
      await cascadeEmailToLinkedIdentities({
        userAdapter: ctx.env.data.users,
        tenant_id: tenantId,
        primaryUserId: user_id,
        sourceUserId: targetUserId,
        email: userFields.email,
        email_verified:
          userFields.email_verified ?? targetUser.email_verified ?? false,
      });
    }

    if (password) {
      // When updating password with a connection specified, use that connection
      // Otherwise, look for Username-Password-Authentication in the primary user's identities
      let passwordIdentity;

      if (connection) {
        // If connection is specified and it's a password connection, use the target user
        if (isPasswordConnection) {
          passwordIdentity = {
            provider: targetUser.provider,
            user_id: userIdParse(targetUserId)!,
          };
        } else {
          throw new HTTPException(400, {
            message: `Cannot set password for connection: ${connection}`,
          });
        }
      } else {
        // Find the identity that actually owns the password row — login
        // looks up passwords by the native database provider (auth2 or
        // auth0 once a tenant is migrated), so prefer that. Match the
        // read path's auth2-first preference (see getUsernamePasswordUser):
        // when both rows coexist during migration, the bcrypt password
        // lives under the auth2 row. Fall back to any
        // Username-Password-Authentication identity for older rows where
        // the provider wasn't a native database provider.
        passwordIdentity =
          userToPatch.identities?.find(
            (i) =>
              i.connection === Strategy.USERNAME_PASSWORD &&
              i.provider === "auth2",
          ) ??
          userToPatch.identities?.find((i) =>
            isUsernamePasswordProvider(i.provider),
          ) ??
          userToPatch.identities?.find(
            (i) => i.connection === Strategy.USERNAME_PASSWORD,
          );

        if (!passwordIdentity) {
          throw new HTTPException(400, {
            message: "User does not have a password identity",
          });
        }
      }

      const userId = `${passwordIdentity.provider}|${passwordIdentity.user_id}`;

      // Mark old password as not current (for password history)
      const existingPassword = await data.passwords.get(tenantId, userId);
      if (existingPassword) {
        await data.passwords.update(tenantId, {
          id: existingPassword.id,
          user_id: userId,
          password: existingPassword.password,
          algorithm: existingPassword.algorithm,
          is_current: false,
        });
      }

      // Create new password
      const { hash, algorithm } = await hashPassword(password);
      await data.passwords.create(tenantId, {
        user_id: userId,
        password: hash,
        algorithm,
        is_current: true,
      });
    }

    // Always return the primary user
    const patchedUser = await ctx.env.data.users.get(tenantId, user_id);

    if (!patchedUser) {
      // we should never reach here UNLESS there's some race condition where another service deletes the users after the update...
      throw new HTTPException(500);
    }

    // Log the user update operation
    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Update a User",
      beforeState: userToPatch,
      afterState: patchedUser,
      targetType: "user",
      targetId: user_id,
      body,
      response: {
        statusCode: 200,
        body: patchedUser,
      },
    });

    return ctx.json(
      auth0UserResponseSchema.parse(
        withDefaultPicture(
          patchedUser,
          (await getTenantBaseUrl(ctx, tenantId, { fallback: "issuer" })).url,
        ),
      ),
    );
  },
});

const postByUser_idIdentities = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "post",
    path: "/{user_id}/identities",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: z.union([
              z.object({ link_with: z.string() }),
              z.object({
                user_id: z.string(),
                provider: z.string(),
                connection: z.string().optional(),
              }),
            ]),
          },
        },
      },
      params: z.object({
        user_id: z.string(),
      }),
    },
    security: [
      {
        Bearer: ["update:users", "auth:write"],
      },
    ],
    responses: {
      201: {
        content: {
          "application/json": {
            schema: z.array(identitySchema),
          },
        },
        description: "Status",
      },
    },
  }),
  handler: async (ctx) => {
    const body = ctx.req.valid("json");
    const { user_id } = ctx.req.valid("param");
    const tenantId = requireTenantId(ctx);

    // Auth0's `{ provider, user_id }` form carries the secondary's id *without*
    // its provider prefix ("for the identifier `google-oauth2|10809...`,
    // `provider` is `google-oauth2` and `user_id` is `10809...`"), and
    // `identities[]` reports it the same way via `userIdParse`. So rebuild the
    // full `provider|id` before looking it up.
    //
    // Test `startsWith(provider|)` rather than "contains a pipe": a bare
    // enterprise id legitimately contains pipes of its own (`samlp|okta|jane`
    // is provider `samlp` plus bare id `okta|jane`), and treating those as
    // already-prefixed would look up a user that does not exist. Callers that
    // do send the whole `auth0|abc` alongside `provider` still resolve.
    const link_with =
      "link_with" in body
        ? body.link_with
        : `${body.provider}|${stripProviderPrefix(body.user_id, body.provider)}`;

    if (link_with === user_id) {
      throw new HTTPException(400, {
        message: "Cannot link a user to itself.",
      });
    }

    // Both ends of the link must exist — updating a nonexistent secondary
    // would otherwise silently no-op and report the link as created.
    const [user, linkWithUser] = await Promise.all([
      ctx.env.data.users.get(tenantId, user_id),
      ctx.env.data.users.get(tenantId, link_with),
    ]);
    if (!user || !linkWithUser) {
      throw new HTTPException(400, {
        message: "Linking an inexistent identity is not allowed.",
      });
    }

    // A linked identity is not addressable as a user — `GET` and `PATCH` both
    // 404 on one — so it cannot be the target of a link either. Accepting it
    // would silently build a second hop (issue #1250).
    if (user.linked_to) {
      throw notFound.user();
    }

    // A plain single-field `linked_to` write. `ctx.env.data` is wrapped with
    // the user-update hooks, so this routes through the `linkUserTo`
    // chokepoint: anything already linked to `link_with` is repointed onto
    // `user_id` rather than being stranded behind a now-secondary parent.
    await ctx.env.data.users.update(tenantId, link_with, {
      linked_to: user_id,
    });

    const linkedusers = await ctx.env.data.users.list(tenantId, {
      page: 0,
      per_page: 10,
      include_totals: false,
      q: `linked_to:${escapeLuceneValue(user_id)}`,
    });

    const identities = [user, ...linkedusers.users].map(pickIdentity);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Link a user identity",
      targetType: "identity",
      targetId: user_id,
    });

    return ctx.json(z.array(identitySchema).parse(identities), {
      status: 201,
    });
  },
});

const deleteByUser_idIdentitiesByProviderByLinked_user_id = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "delete",
    path: "/{user_id}/identities/{provider}/{linked_user_id}",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        user_id: z.string(),
        provider: z.string(),
        linked_user_id: z.string(),
      }),
    },
    security: [
      {
        Bearer: ["update:users", "auth:write"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.array(auth0UserResponseSchema),
          },
        },
        description: "Status",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id, provider, linked_user_id } = ctx.req.valid("param");
    const tenantId = requireTenantId(ctx);

    await ctx.env.data.users.unlink(
      tenantId,
      user_id,
      provider,
      linked_user_id,
    );

    const user = await ctx.env.data.users.get(tenantId, user_id);
    if (!user) {
      throw notFound.user();
    }

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Unlink a user identity",
      targetType: "identity",
      targetId: user_id,
    });

    return ctx.json([
      auth0UserResponseSchema.parse(
        withDefaultPicture(
          user,
          (await getTenantBaseUrl(ctx, tenantId, { fallback: "issuer" })).url,
        ),
      ),
    ]);
  },
});

const getByUser_idConnectedClients = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "get",
    path: "/{user_id}/connected-clients",
    request: {
      query: querySchema,
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        user_id: z.string(),
      }),
    },
    security: [
      {
        Bearer: ["read:clients", "read:users", "auth:read"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              z.array(connectedClientSchema),
              connectedClientsWithTotalsSchema,
              connectedClientsWithNextSchema,
            ]),
          },
        },
        description:
          "List of clients connected to this user (created via IAT-gated DCR).",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const { include_totals, page, per_page, from, take } =
      ctx.req.valid("query");
    const tenantId = requireTenantId(ctx);

    const result = await ctx.env.data.clients.list(tenantId, {
      page,
      per_page,
      include_totals,
      from,
      take,
      q: `owner_user_id:${escapeLuceneValue(user_id)}`,
    });

    // Filter out soft-deleted clients and project to the slim shape so
    // we never leak secrets or internal config to the connected-apps UI.
    const connectedClients = result.clients
      .filter(
        (client) =>
          client.client_metadata?.status !== "deleted" &&
          // Defensive: adapters that ignore `q` (DynamoDB) must not hand back
          // other users' clients.
          client.owner_user_id === user_id,
      )
      .map((client) => connectedClientSchema.parse(client));

    // Checkpoint (from/take): { connected_clients, next }. The cursor comes
    // from the adapter's unfiltered last row, so dropping soft-deleted clients
    // can shorten a page but never breaks the walk. Checkpoint is an authhero
    // extension here; Auth0 pages this endpoint by offset only.
    if (from !== undefined || take !== undefined) {
      return ctx.json({
        connected_clients: connectedClients,
        next: result.totals?.next,
      });
    }

    if (!include_totals) {
      return ctx.json(connectedClients);
    }

    return ctx.json({
      connected_clients: connectedClients,
      start: result.totals?.start ?? 0,
      limit: result.totals?.limit ?? 0,
      length: connectedClients.length,
    });
  },
});

const getByUser_idSessions = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "get",
    path: "/{user_id}/sessions",
    request: {
      query: querySchema,
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        user_id: z.string(),
      }),
    },

    security: [
      {
        Bearer: ["read:users", "auth:read"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              z.array(sessionSchema),
              sessionsWithTotalsSchema,
              sessionsWithNextSchema,
            ]),
          },
        },
        description: "List of sessions",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const { include_totals, page, per_page, from, take } =
      ctx.req.valid("query");
    const tenantId = requireTenantId(ctx);

    const sessions = await ctx.env.data.sessions.list(tenantId, {
      page,
      per_page,
      include_totals,
      from,
      take,
      q: `user_id:${escapeLuceneValue(user_id)}`,
    });

    // Checkpoint (from/take) is an authhero extension here; Auth0 pages this
    // endpoint by offset only.
    if (from !== undefined || take !== undefined) {
      // Defensive: adapters that ignore `q` (DynamoDB) must not hand back other
      // users' sessions.
      return ctx.json({
        sessions: sessions.sessions.filter((s) => s.user_id === user_id),
        next: sessions.next,
      });
    }

    return ctx.json(listResponse(include_totals, sessions, "sessions"));
  },
});

const getByUser_idRefreshTokens = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "get",
    path: "/{user_id}/refresh-tokens",
    request: {
      query: querySchema,
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        user_id: z.string(),
      }),
    },

    security: [
      {
        Bearer: ["read:refresh_tokens", "read:users"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              refreshTokensWithNextSchema,
              refreshTokensWithTotalsSchema,
              z.array(refreshTokenResponseSchema),
            ]),
          },
        },
        description: "List of refresh tokens",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const { include_totals, page, per_page, from, take, sort } =
      ctx.req.valid("query");
    const tenantId = requireTenantId(ctx);

    const result = await ctx.env.data.refreshTokens.list(tenantId, {
      page,
      per_page,
      include_totals,
      from,
      take,
      sort: parseSort(sort),
      // Exact predicate rather than a `q` filter: the Lucene grammar splits on
      // ` OR ` before tokenizing, so a crafted user id can otherwise match
      // another user's tokens.
      user_id,
    });

    const tokens = result.refresh_tokens.map((token) =>
      refreshTokenResponseSchema.parse(token),
    );

    // Checkpoint (keyset) pagination — the only style Auth0 offers here, so
    // an Auth0 SDK client gets the { tokens, next } shape it expects.
    if (from !== undefined || take !== undefined) {
      return ctx.json(
        refreshTokensWithNextSchema.parse({ tokens, next: result.next }),
      );
    }

    // Offset pagination, kept for the admin UI and to match the sibling
    // /users/{user_id}/sessions route.
    if (include_totals) {
      return ctx.json(
        refreshTokensWithTotalsSchema.parse({
          tokens,
          start: result.start,
          limit: result.limit,
          length: tokens.length,
          total: result.length,
        }),
      );
    }

    return ctx.json(tokens);
  },
});

const deleteByUser_idRefreshTokens = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "delete",
    path: "/{user_id}/refresh-tokens",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        user_id: z.string(),
      }),
    },
    security: [
      {
        Bearer: ["delete:refresh_tokens"],
      },
    ],
    responses: {
      204: {
        description: "Refresh tokens revoked",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const tenantId = requireTenantId(ctx);

    const revoked = await revokeUserRefreshTokens(ctx, tenantId, user_id);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: `Revoked ${revoked} refresh token(s)`,
      targetType: "refresh_token",
      targetId: user_id,
      userId: user_id,
    });

    return ctx.body(null, 204);
  },
});

const postByUser_idInvalidateRememberBrowser = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "post",
    path: "/{user_id}/multifactor/actions/invalidate-remember-browser",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        user_id: z.string(),
      }),
    },
    security: [
      {
        Bearer: ["update:users"],
      },
    ],
    responses: {
      204: {
        description:
          "Every browser remembered for the user's MFA has to complete MFA again",
      },
      404: {
        description: "User not found",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const tenantId = requireTenantId(ctx);

    const user = await ctx.env.data.users.get(tenantId, user_id);
    if (!user) {
      throw notFound.user();
    }

    await invalidateRememberedBrowsers(ctx, tenantId, user_id);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Invalidated remembered browsers for MFA",
      targetType: "user",
      targetId: user_id,
      userId: user_id,
    });

    return ctx.body(null, 204);
  },
});

const getByUser_idLogs = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "get",
    path: "/{user_id}/logs",
    request: {
      query: querySchema,
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        user_id: z.string(),
      }),
    },
    security: [
      {
        Bearer: ["read:logs", "auth:read"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              z.array(logSchema),
              logsWithTotalsSchema,
              logsWithNextSchema,
            ]),
          },
        },
        description: "List of logs across the user and any linked accounts",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const {
      include_totals,
      page,
      per_page,
      sort,
      q: callerQ,
      from,
      take,
    } = ctx.req.valid("query");
    const tenantId = requireTenantId(ctx);

    const user = await ctx.env.data.users.get(tenantId, user_id);
    if (!user || user.linked_to) {
      throw notFound.user();
    }

    const linked = await ctx.env.data.users.list(tenantId, {
      page: 0,
      per_page: 100,
      include_totals: false,
      q: `linked_to:${escapeLuceneValue(user_id)}`,
    });

    const userIds = [user_id, ...linked.users.map((u) => u.user_id)];
    const userIdClause = userIds
      .map((id) => `user_id:${escapeLuceneValue(id)}`)
      .join(" OR ");
    // luceneFilter has no parentheses / precedence support: it splits on
    // " OR " globally. Without sanitization, callerQ containing " OR ..."
    // (or a leading boolean operator) could escape the user_id grouping
    // and broaden the result to other users' logs. Strip leading AND/OR
    // and reject any callerQ that still contains a top-level OR — what
    // remains is AND-joined onto the user_id clause.
    let q = userIdClause;
    if (callerQ) {
      const trimmed = callerQ.trim().replace(/^(AND|OR)\s+/i, "");
      if (/\sOR\s/i.test(trimmed)) {
        throw new HTTPException(400, {
          message: "q must not contain top-level OR",
        });
      }
      if (trimmed) {
        q = `${userIdClause} ${trimmed}`;
      }
    }

    const result = await ctx.env.data.logs.list(tenantId, {
      page,
      per_page,
      include_totals,
      sort: parseSort(sort),
      q,
      from,
      take,
    });

    // Checkpoint (from/take): { logs, next }. The cursor is minted under the
    // sort it was issued with, so a replay with a different sort is a 400.
    if (from !== undefined || take !== undefined) {
      return ctx.json({ logs: result.logs, next: result.next });
    }

    return ctx.json(listResponse(include_totals, result, "logs"));
  },
});

const getByUser_idPermissions = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "get",
    path: "/{user_id}/permissions",
    request: {
      params: z.object({
        user_id: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      query: querySchema,
    },
    security: [
      {
        Bearer: ["read:users", "auth:read"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              userPermissionWithDetailsListSchema,
              userPermissionsWithNextSchema,
            ]),
          },
        },
        description: "User permissions",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");

    const { page, per_page, sort, q, from, take } = ctx.req.valid("query");
    const tenantId = requireTenantId(ctx);

    // Checkpoint mode has a fixed (resource server, permission, organization)
    // order and no free-text filter.
    if ((from !== undefined || take !== undefined) && (sort || q)) {
      throw new HTTPException(400, {
        message:
          "sort and q are not supported with checkpoint pagination for user permissions",
      });
    }

    // Check if user exists first
    const user = await ctx.env.data.users.get(tenantId, user_id);
    if (!user) {
      throw notFound.user();
    }

    // Checkpoint (from/take) is an authhero extension here; Auth0 pages this
    // endpoint by offset only.
    if (from !== undefined || take !== undefined) {
      const adapter = ctx.env.data.userPermissions;
      if (!adapter.listCheckpoint) {
        throw new HTTPException(501, {
          message:
            "Checkpoint pagination is not supported for user permissions by this data adapter",
        });
      }
      const result = await adapter.listCheckpoint(tenantId, user_id, {
        from,
        take,
      });
      return ctx.json({ permissions: result.permissions, next: result.next });
    }

    // Get permissions assigned to this user using the new adapter
    const permissions = await ctx.env.data.userPermissions.list(
      tenantId,
      user_id,
      {
        page,
        per_page,
        include_totals: false,
        sort: parseSort(sort),
        q,
      },
    );

    return ctx.json(permissions);
  },
});

const postByUser_idPermissions = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "post",
    path: "/{user_id}/permissions",
    request: {
      params: z.object({
        user_id: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: z.object({
              permissions: z.array(
                z.object({
                  permission_name: z.string(),
                  resource_server_identifier: z.string(),
                  organization_id: z.string().optional(),
                }),
              ),
            }),
          },
        },
      },
    },
    security: [
      {
        Bearer: ["update:users", "auth:write"],
      },
    ],
    responses: {
      201: {
        description: "Permissions assigned to user",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const { permissions } = ctx.req.valid("json");
    const tenantId = requireTenantId(ctx);

    // Check if user exists first
    const user = await ctx.env.data.users.get(tenantId, user_id);
    if (!user) {
      throw notFound.user();
    }

    // Use the new user permissions adapter to create permissions
    for (const permission of permissions) {
      const success = await ctx.env.data.userPermissions.create(
        tenantId,
        user_id,
        {
          user_id,
          resource_server_identifier: permission.resource_server_identifier,
          permission_name: permission.permission_name,
          organization_id: permission.organization_id,
        },
        permission.organization_id,
      );

      if (!success) {
        throw new HTTPException(500, {
          message: "Failed to assign permissions to user",
        });
      }
    }

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Assign permissions to a user",
      targetType: "user_permission",
      targetId: user_id,
    });

    return ctx.json(
      { message: "Permissions assigned successfully" },
      { status: 201 },
    );
  },
});

const deleteByUser_idPermissions = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "delete",
    path: "/{user_id}/permissions",
    request: {
      params: z.object({
        user_id: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: z.object({
              permissions: z.array(
                z.object({
                  permission_name: z.string(),
                  resource_server_identifier: z.string(),
                  organization_id: z.string().optional(),
                }),
              ),
            }),
          },
        },
      },
    },
    security: [
      {
        Bearer: ["update:users", "auth:write"],
      },
    ],
    responses: {
      200: {
        description: "Permissions removed from user",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const { permissions } = ctx.req.valid("json");
    const tenantId = requireTenantId(ctx);

    // Check if user exists first
    const user = await ctx.env.data.users.get(tenantId, user_id);
    if (!user) {
      throw notFound.user();
    }

    // Use the new user permissions adapter to remove permissions
    for (const permission of permissions) {
      const success = await ctx.env.data.userPermissions.remove(
        tenantId,
        user_id,
        {
          resource_server_identifier: permission.resource_server_identifier,
          permission_name: permission.permission_name,
        },
        permission.organization_id,
      );

      if (!success) {
        throw new HTTPException(500, {
          message: "Failed to remove permissions from user",
        });
      }
    }

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Remove permissions from a user",
      targetType: "user_permission",
      targetId: user_id,
    });

    return ctx.json({ message: "Permissions removed successfully" });
  },
});

const getByUser_idRoles = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "get",
    path: "/{user_id}/roles",
    request: {
      params: z.object({ user_id: z.string() }),
      query: querySchema,
      headers: z.object({ "tenant-id": z.string() }),
    },
    security: [{ Bearer: ["read:users", "auth:read"] }],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([roleListSchema, userRolesWithNextSchema]),
          },
        },
        description: "User roles",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const { from, take } = ctx.req.valid("query");
    const tenantId = requireTenantId(ctx);

    const user = await ctx.env.data.users.get(tenantId, user_id);
    if (!user) throw notFound.user();

    // Checkpoint (from/take) is an authhero extension here; Auth0 pages this
    // endpoint by offset only.
    if (from !== undefined || take !== undefined) {
      const adapter = ctx.env.data.userRoles;
      if (!adapter.listCheckpoint) {
        throw new HTTPException(501, {
          message:
            "Checkpoint pagination is not supported for user roles by this data adapter",
        });
      }
      const result = await adapter.listCheckpoint(
        tenantId,
        user_id,
        { from, take },
        "", // Global roles should have empty string organization_id
      );
      return ctx.json({ roles: result.roles, next: result.next });
    }

    const roles = await ctx.env.data.userRoles.list(
      tenantId,
      user_id,
      undefined,
      "", // Global roles should have empty string organization_id
    );
    return ctx.json(roles);
  },
});

const postByUser_idRoles = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "post",
    path: "/{user_id}/roles",
    request: {
      params: z.object({ user_id: z.string() }),
      headers: z.object({ "tenant-id": z.string() }),
      body: {
        content: {
          "application/json": {
            schema: z.object({ roles: z.array(z.string()) }),
          },
        },
      },
    },
    security: [{ Bearer: ["update:users", "auth:write"] }],
    responses: { 201: { description: "Roles assigned to user" } },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const { roles } = ctx.req.valid("json");
    const tenantId = requireTenantId(ctx);

    const user = await ctx.env.data.users.get(tenantId, user_id);
    if (!user) throw notFound.user();

    // Create roles one by one using the new API
    for (const roleId of roles) {
      const ok = await ctx.env.data.userRoles.create(
        tenantId,
        user_id,
        roleId,
        "", // Global roles should have empty string organization_id
      );
      if (!ok) {
        throw new HTTPException(500, {
          message: "Failed to assign roles to user",
        });
      }
    }

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Assign roles to a user",
      targetType: "user_role",
      targetId: user_id,
    });

    return ctx.json(
      { message: "Roles assigned successfully" },
      { status: 201 },
    );
  },
});

const deleteByUser_idRoles = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "delete",
    path: "/{user_id}/roles",
    request: {
      params: z.object({ user_id: z.string() }),
      headers: z.object({ "tenant-id": z.string() }),
      body: {
        content: {
          "application/json": {
            schema: z.object({ roles: z.array(z.string()) }),
          },
        },
      },
    },
    security: [{ Bearer: ["update:users", "auth:write"] }],
    responses: { 200: { description: "Roles removed from user" } },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const { roles } = ctx.req.valid("json");
    const tenantId = requireTenantId(ctx);

    const user = await ctx.env.data.users.get(tenantId, user_id);
    if (!user) throw notFound.user();

    // Remove roles one by one using the new API
    for (const roleId of roles) {
      const ok = await ctx.env.data.userRoles.remove(
        tenantId,
        user_id,
        roleId,
        "", // Global roles should have empty string organization_id
      );
      if (!ok) {
        throw new HTTPException(500, {
          message: "Failed to remove roles from user",
        });
      }
    }

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Remove roles from a user",
      targetType: "user_role",
      targetId: user_id,
    });

    return ctx.json({ message: "Roles removed successfully" });
  },
});

const getByUser_idOrganizations = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "get",
    path: "/{user_id}/organizations",
    request: {
      params: z.object({
        user_id: z.string(),
      }),
      query: querySchema,
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [{ Bearer: ["read:users", "auth:read"] }],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              userOrganizationsWithTotalsSchema,
              userOrganizationsWithNextSchema,
              z.array(organizationSchema),
            ]),
          },
        },
        description: "List of user organizations",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const { page, per_page, include_totals, sort, from, take } =
      ctx.req.valid("query");
    const tenantId = requireTenantId(ctx);

    // First verify user exists
    const user = await ctx.env.data.users.get(tenantId, user_id);
    if (!user) {
      throw notFound.user();
    }

    // Get organizations for the user using the new method
    const result = await ctx.env.data.userOrganizations.listUserOrganizations(
      tenantId,
      user_id,
      {
        page,
        per_page,
        from,
        take,
        sort: parseSort(sort),
      },
    );

    // Checkpoint (from/take) is an authhero extension here; Auth0 pages this
    // endpoint by offset only.
    if (from !== undefined || take !== undefined) {
      return ctx.json({
        organizations: result.organizations,
        next: result.next,
      });
    }

    if (include_totals) {
      return ctx.json({
        organizations: result.organizations,
        start: result.start,
        limit: result.limit,
        length: result.organizations.length,
        total: result.length,
      });
    }

    return ctx.json(result.organizations);
  },
});

const deleteByUser_idOrganizationsByOrganization_id = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "delete",
    path: "/{user_id}/organizations/{organization_id}",
    request: {
      params: z.object({
        user_id: z.string(),
        organization_id: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [{ Bearer: ["update:users", "auth:write"] }],
    responses: {
      200: {
        description: "User removed from organization successfully",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id, organization_id } = ctx.req.valid("param");
    const tenantId = requireTenantId(ctx);

    // First verify user exists
    const user = await ctx.env.data.users.get(tenantId, user_id);
    if (!user) {
      throw notFound.user();
    }

    // Find the membership to remove
    const userOrgs = await ctx.env.data.userOrganizations.list(tenantId, {
      q: `user_id:${escapeLuceneValue(user_id)}`,
      per_page: 100, // Should be enough for most cases
    });

    const membershipToRemove = userOrgs.userOrganizations.find(
      (uo) => uo.organization_id === organization_id,
    );

    if (!membershipToRemove) {
      throw notFound.member();
    }

    await ctx.env.data.userOrganizations.remove(
      tenantId,
      membershipToRemove.id,
    );

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Remove a user from an organization",
      targetType: "user_organization",
      targetId: user_id,
    });

    return ctx.json({
      message: "User removed from organization successfully",
    });
  },
});

// Groups the user is a direct member of (#1883), as Auth0's
// GET /users/{id}/groups.
const userGroupSchema = groupResponseSchema.extend({
  membership_created_at: z.string().openapi({
    description: "When the user was added to the group",
  }),
});

const getByUser_idGroups = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "get",
    path: "/{user_id}/groups",
    request: {
      params: z.object({ user_id: z.string() }),
      query: groupListQuerySchema,
      headers: z.object({ "tenant-id": z.string().optional() }),
    },
    security: [{ Bearer: ["read:groups"] }],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              z.array(userGroupSchema),
              withTotals({ groups: z.array(userGroupSchema) }),
              withNext({ groups: z.array(userGroupSchema) }),
            ]),
          },
        },
        description: "Groups of the user",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const { page, per_page, include_totals, from, take } =
      ctx.req.valid("query");
    const tenantId = requireTenantId(ctx);
    const { userGroups } = requireGroupAdapters(ctx.env.data);

    const user = await ctx.env.data.users.get(tenantId, user_id);
    if (!user) throw notFound.user();

    const checkpoint = from !== undefined || take !== undefined;
    const result = await userGroups.listGroups(
      tenantId,
      user_id,
      checkpoint ? { from, take: take ?? 50 } : { page, per_page },
    );
    const groups = result.groups.map((group) =>
      toGroupResponse(group, tenantId),
    );

    if (checkpoint) {
      return ctx.json({ groups, next: result.next });
    }
    return ctx.json(
      listResponse(include_totals, { ...result, groups }, "groups"),
    );
  },
});

export const userRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>({ defaultHook: managementValidationHook }).openapiRoutes([
  getRoot,
  getByUser_id,
  deleteByUser_id,
  postRoot,
  patchByUser_id,
  postByUser_idIdentities,
  deleteByUser_idIdentitiesByProviderByLinked_user_id,
  getByUser_idConnectedClients,
  getByUser_idSessions,
  getByUser_idRefreshTokens,
  deleteByUser_idRefreshTokens,
  postByUser_idInvalidateRememberBrowser,
  getByUser_idLogs,
  getByUser_idPermissions,
  postByUser_idPermissions,
  deleteByUser_idPermissions,
  getByUser_idRoles,
  postByUser_idRoles,
  deleteByUser_idRoles,
  getByUser_idOrganizations,
  deleteByUser_idOrganizationsByOrganization_id,
  getByUser_idGroups,
  getByUser_idEffectivePermissions,
  getByUser_idEffectiveRoles,
] as const);
