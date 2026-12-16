import { Context } from "hono";
import {
  Connection,
  LogTypes,
  RefreshToken,
  Session,
  SessionAuthentication,
  Strategy,
  User,
} from "@authhero/adapter-interfaces";
import { JSONHTTPException } from "../errors/json-http-exception";
import { Bindings, Variables } from "../types";
import { listAllTenantConnections } from "./database-connection-scope";
import { enforcedDomains, googleWorkspaceDomains } from "./google-workspace";
import { logMessage } from "./logging";
import { emailDomain } from "./self-service-connections";
import { isSessionLive } from "./session-transfer";
import { resolvePrimaryUser } from "./users";

/**
 * Google Workspace enforcement (`options.enforced_domains` on a `google-apps`
 * connection): accounts of an enforced domain can only be used after a sign-in
 * through that connection, whichever way in the user takes.
 *
 * The policy is the tenant's, not the application's, and is evaluated on the
 * account a login resolves to: its own email and those of its linked
 * identities. So a private account linked to a protected one is no way around
 * it. How the user signed in is recorded on the browser session, and refresh
 * tokens keep the connection they were issued for.
 */

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;

/** `name` of the session authentication method recorded for these sign-ins. */
export const SESSION_FEDERATED_METHOD_NAME = "federated";

export const WORKSPACE_SIGN_IN_REQUIRED =
  "Your organization requires you to sign in with your Google Workspace account.";

/** A sign-in through a `google-apps` connection. */
export interface WorkspaceSignIn {
  connection: string;
  /**
   * `hd` of the validated ID token. Refresh tokens only store the connection:
   * its strategy refuses every account outside the connection's domains, so
   * the connection stands for a validated hosted domain.
   */
  hosted_domain?: string;
}

/** Enforced domain → the connections that claim it. More than one is a misconfiguration. */
export type WorkspacePolicy = Map<string, Connection[]>;

/**
 * `message` is the sentence for the user, so screens that show an error's
 * message show that. API clients get the OAuth error body.
 */
export class WorkspaceSignInRequiredError extends JSONHTTPException {
  constructor() {
    super(400, {
      error: "access_denied",
      error_description: WORKSPACE_SIGN_IN_REQUIRED,
      message: WORKSPACE_SIGN_IN_REQUIRED,
    });
    this.message = WORKSPACE_SIGN_IN_REQUIRED;
  }
}

// The checks of one request share one read of the connections.
const policies = new WeakMap<
  Ctx,
  Map<string, Promise<WorkspacePolicy | undefined>>
>();

async function loadPolicy(
  ctx: Ctx,
  tenantId: string,
): Promise<WorkspacePolicy | undefined> {
  const policy: WorkspacePolicy = new Map();
  // Every connection of the tenant, also those not enabled on the client:
  // an application without the connection must not be a way in.
  for (const connection of await listAllTenantConnections(
    ctx.env.data.connections,
    tenantId,
  )) {
    if (connection.strategy !== Strategy.GOOGLE_APPS) continue;
    for (const domain of enforcedDomains(connection.options)) {
      policy.set(domain, [...(policy.get(domain) ?? []), connection]);
    }
  }
  return policy.size > 0 ? policy : undefined;
}

/** The tenant's policy, or undefined when no connection enforces a domain. */
export function getWorkspacePolicy(
  ctx: Ctx,
  tenantId: string,
): Promise<WorkspacePolicy | undefined> {
  let tenants = policies.get(ctx);
  if (!tenants) {
    tenants = new Map();
    policies.set(ctx, tenants);
  }
  let policy = tenants.get(tenantId);
  if (!policy) {
    policy = loadPolicy(ctx, tenantId);
    tenants.set(tenantId, policy);
  }
  return policy;
}

function claimString(claims: unknown, name: string): string | undefined {
  if (typeof claims !== "object" || claims === null) return undefined;
  const value: unknown = Object.entries(claims).find(
    ([key]) => key === name,
  )?.[1];
  return typeof value === "string" ? value : undefined;
}

/** Whether accounts with this email have to sign in through Google Workspace. */
export async function isWorkspaceEnforcedEmail(
  ctx: Ctx,
  tenantId: string,
  email: string,
): Promise<boolean> {
  const policy = await getWorkspacePolicy(ctx, tenantId);
  return !!policy && protectedDomains(policy, [emailDomain(email)]).length > 0;
}

/** Which of these domains are enforced. */
function protectedDomains(
  policy: WorkspacePolicy,
  domains: (string | undefined)[],
): string[] {
  return [
    ...new Set(
      domains
        .map((domain) => domain?.trim().toLowerCase())
        .filter((domain): domain is string => !!domain && policy.has(domain)),
    ),
  ];
}

function userDomains(user: User): (string | undefined)[] {
  return [
    emailDomain(user.email),
    ...(user.identities ?? []).flatMap((identity) => [
      emailDomain(identity.email),
      emailDomain(claimString(identity.profileData, "email")),
      identity.provider === Strategy.GOOGLE_OAUTH2 ||
      identity.provider === Strategy.GOOGLE_APPS
        ? claimString(identity.profileData, "hd")
        : undefined,
    ]),
  ];
}

/**
 * The one connection that all of these domains have to be signed in through.
 * Undefined when a domain is claimed by several connections, or the domains
 * belong to different ones: nothing is picked then, and nobody gets in.
 */
function designatedConnection(
  policy: WorkspacePolicy,
  domains: string[],
): Connection | undefined {
  const connections = new Set(domains.flatMap((it) => policy.get(it) ?? []));
  const [connection, ...others] = connections;
  return others.length === 0 ? connection : undefined;
}

function isSignInThrough(
  connection: Connection,
  signIn: WorkspaceSignIn,
): boolean {
  return (
    signIn.connection === connection.name &&
    (signIn.hosted_domain === undefined ||
      googleWorkspaceDomains(connection.options).has(
        signIn.hosted_domain.toLowerCase(),
      ))
  );
}

/** The `authentication` of a new session for a user who signed in this way. */
export function workspaceSessionAuthentication(
  signIn: WorkspaceSignIn,
): SessionAuthentication {
  return {
    methods: [
      {
        name: SESSION_FEDERATED_METHOD_NAME,
        timestamp: new Date().toISOString(),
        connection: signIn.connection,
        hosted_domain: signIn.hosted_domain,
      },
    ],
  };
}

/** The user as stored now, with the linked identities, and its primary. */
async function loadAccount(ctx: Ctx, tenantId: string, user: User) {
  const { users } = ctx.env.data;
  const stored = (await users.get(tenantId, user.user_id)) ?? user;
  return {
    stored,
    primary: await resolvePrimaryUser(users, tenantId, stored),
  };
}

/**
 * The Workspace sign-ins recorded on a browser session. They only count for
 * the session's own user: a session used to impersonate somebody says nothing
 * about how that person signed in.
 */
async function sessionSignIns(
  ctx: Ctx,
  tenantId: string,
  sessionId: string,
  primaryId: string,
): Promise<WorkspaceSignIn[]> {
  const { data } = ctx.env;
  const session = await data.sessions.get(tenantId, sessionId);
  // Adapters also return expired sessions.
  if (!isSessionLive(session)) return [];

  if (session.user_id !== primaryId) {
    const user = await data.users.get(tenantId, session.user_id);
    if (!user) return [];
    const primary = await resolvePrimaryUser(data.users, tenantId, user);
    if (primary.user_id !== primaryId) return [];
  }

  return (session.authentication?.methods ?? []).flatMap((method) =>
    method.name === SESSION_FEDERATED_METHOD_NAME &&
    method.connection &&
    method.hosted_domain
      ? [{ connection: method.connection, hosted_domain: method.hosted_domain }]
      : [],
  );
}

/**
 * The Workspace sign-in a refresh token was issued for.
 *
 * Tokens from a custom token exchange (no login session) carry the strategy of
 * the user they were issued for, not one the user went through, and so may
 * tokens of a session that was transferred from one. Those only have the
 * session to show for it.
 */
export function refreshTokenSignIn(
  token: Pick<
    RefreshToken,
    "login_id" | "auth_connection" | "auth_strategy" | "session_transfer"
  >,
): WorkspaceSignIn | undefined {
  return token.login_id &&
    !token.session_transfer &&
    token.auth_connection &&
    token.auth_strategy?.strategy === Strategy.GOOGLE_APPS
    ? { connection: token.auth_connection }
    : undefined;
}

export interface WorkspaceCheckParams {
  user: User;
  /** The sign-in this request completes, or a token was issued for. */
  signIn?: WorkspaceSignIn;
  /** The browser session the user is signed in with. */
  sessionId?: string;
}

export type WorkspaceCheckResult =
  /** The account is not protected. */
  | { status: "unprotected" }
  /** Protected, and the user signed in as required. */
  | { status: "satisfied"; signIn: WorkspaceSignIn }
  | { status: "denied"; reason: string };

/** Whether the account may be used with this sign-in or session. */
export async function checkWorkspacePolicy(
  ctx: Ctx,
  tenantId: string,
  { user, signIn, sessionId }: WorkspaceCheckParams,
): Promise<WorkspaceCheckResult> {
  const policy = await getWorkspacePolicy(ctx, tenantId);
  if (!policy) return { status: "unprotected" };

  const { stored, primary } = await loadAccount(ctx, tenantId, user);
  const domains = protectedDomains(
    policy,
    [user, stored, primary].flatMap(userDomains),
  );
  if (domains.length === 0) return { status: "unprotected" };

  const connection = designatedConnection(policy, domains);
  if (!connection) {
    return {
      status: "denied",
      reason: `More than one connection enforces Google Workspace sign-in for this account (${domains.join(", ")})`,
    };
  }

  const signIns = [
    ...(signIn ? [signIn] : []),
    ...(sessionId
      ? await sessionSignIns(ctx, tenantId, sessionId, primary.user_id)
      : []),
  ];
  const valid = signIns.find((it) => isSignInThrough(connection, it));
  return valid
    ? { status: "satisfied", signIn: valid }
    : {
        status: "denied",
        reason: `Accounts of ${domains.join(", ")} have to sign in through the connection ${connection.name}`,
      };
}

async function logDenial(
  ctx: Ctx,
  tenantId: string,
  reason: string,
  userId?: string,
): Promise<void> {
  await logMessage(ctx, tenantId, {
    type: LogTypes.FAILED_LOGIN,
    description: `Google Workspace sign-in required: ${reason}`,
    userId,
  });
}

/**
 * Throw unless the account may be used. Returns the sign-in that satisfied the
 * policy, or undefined when the account is not protected.
 */
export async function enforceWorkspacePolicy(
  ctx: Ctx,
  tenantId: string,
  params: WorkspaceCheckParams,
): Promise<WorkspaceSignIn | undefined> {
  const result = await checkWorkspacePolicy(ctx, tenantId, params);
  if (result.status === "denied") {
    await logDenial(ctx, tenantId, result.reason, params.user.user_id);
    throw new WorkspaceSignInRequiredError();
  }
  return result.status === "satisfied" ? result.signIn : undefined;
}

/**
 * Whether a browser session may still be used. A session that may not is
 * treated as absent, so the user is asked to sign in: this is what happens to
 * sessions from before a domain was enforced.
 */
export async function isSessionAllowedByWorkspacePolicy(
  ctx: Ctx,
  tenantId: string,
  session: Pick<Session, "id" | "user_id">,
): Promise<boolean> {
  if (!(await getWorkspacePolicy(ctx, tenantId))) return true;
  const user = await ctx.env.data.users.get(tenantId, session.user_id);
  if (!user) return true;
  const result = await checkWorkspacePolicy(ctx, tenantId, {
    user,
    sessionId: session.id,
  });
  return result.status !== "denied";
}

/**
 * Why the claims of a Google ID token can't be relied on. The token comes
 * straight from Google's token endpoint over TLS, which stands in for the
 * signature (OpenID Connect Core 3.1.3.7); issuer, audience and expiry are
 * still to be checked.
 */
export function googleIdTokenError(
  claims: Record<string, unknown>,
  clientId: string | undefined,
): string | undefined {
  if (
    claims.iss !== "https://accounts.google.com" &&
    claims.iss !== "accounts.google.com"
  ) {
    return "The ID token was not issued by Google";
  }
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!clientId || audiences.length !== 1 || audiences[0] !== clientId) {
    return "The ID token was issued to another client";
  }
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= Date.now()) {
    return "The ID token has expired";
  }
  return undefined;
}

export interface FederatedAccount {
  /** The connection the account signed in through. */
  connection: Connection;
  email?: string;
  /** The claims of the identity provider, when the strategy has them. */
  claims: Record<string, unknown> | null;
}

/**
 * Where a login that comes back from an identity provider goes, decided before
 * a user is looked up or created. Returns the connection to send the user on
 * to, or undefined to continue with this login. Throws when the account needs
 * a Workspace sign-in that can't be started from here.
 */
export async function routeFederatedAccount(
  ctx: Ctx,
  client: { tenant: { id: string }; connections: Connection[] },
  { connection, email, claims }: FederatedAccount,
): Promise<Connection | undefined> {
  const tenantId = client.tenant.id;
  const policy = await getWorkspacePolicy(ctx, tenantId);
  if (!policy) return undefined;

  const deny = async (reason: string) => {
    await logDenial(ctx, tenantId, reason);
    return new WorkspaceSignInRequiredError();
  };

  const isGoogle =
    connection.strategy === Strategy.GOOGLE_OAUTH2 ||
    connection.strategy === Strategy.GOOGLE_APPS;
  if (isGoogle) {
    const invalid = claims
      ? googleIdTokenError(claims, connection.options.client_id)
      : "The connection returned no ID token claims";
    if (invalid) throw await deny(invalid);
  }

  const hostedDomain = isGoogle
    ? claimString(claims, "hd")?.toLowerCase()
    : undefined;
  const domains = protectedDomains(policy, [hostedDomain, emailDomain(email)]);
  if (domains.length === 0) return undefined;

  const designated = designatedConnection(policy, domains);
  if (!designated) {
    throw await deny(
      `More than one connection enforces Google Workspace sign-in for ${domains.join(", ")}`,
    );
  }
  if (connection.name === designated.name) return undefined;

  // `hd` is what makes it an account of the customer's Workspace. A consumer
  // Google account with a company email has none, and is not let in.
  if (
    connection.strategy !== Strategy.GOOGLE_OAUTH2 ||
    !hostedDomain ||
    !googleWorkspaceDomains(designated.options).has(hostedDomain)
  ) {
    throw await deny(
      `Accounts of ${domains.join(", ")} have to sign in through the connection ${designated.name}`,
    );
  }
  const enabled = client.connections.find((it) => it.name === designated.name);
  if (!enabled) {
    throw await deny(
      `The connection ${designated.name} is not enabled for the application`,
    );
  }
  return enabled;
}
