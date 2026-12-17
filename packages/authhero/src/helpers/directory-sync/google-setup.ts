import { Context } from "hono";
import { z } from "@hono/zod-openapi";
import { nanoid } from "nanoid";
import {
  Connection,
  LogType,
  LogTypes,
  Strategy,
} from "@authhero/adapter-interfaces";
import { OAuth2RequestError, generateCodeVerifier } from "../../oauth2-client";
import {
  createGoogleClient,
  hostedDomainHint,
} from "../../strategies/google-apps";
import {
  resolveConnectionCallbackUrl,
  useStoredConnectionCallbackUrl,
} from "../../strategies";
import { Bindings, Variables } from "../../types";
import { parseJWT } from "../../utils/jwt";
import {
  consentTarget,
  googleDirectoryScopes,
  googleWorkspaceClaimsError,
  googleWorkspaceDomains,
} from "../google-workspace";
import { logMessage } from "../logging";
import { getBaseData } from "../request-data";
import { setTenantId } from "../set-tenant-id";
import { createGoogleDirectory } from "./google-directory";
import { DirectorySourceError } from "./source";

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;

/**
 * Tells this flow's `state` from a sign-in's, as both come back to the same
 * callback. No sign-in state can start with it: nanoid never gives a dot.
 */
const STATE_PREFIX = "directory.";
const STATE_TTL_MS = 10 * 60 * 1000;

const setupStateSchema = z.object({
  tenant_id: z.string(),
  /** {@link consentTarget} of the connection when the flow began. */
  target: z.string(),
});

/** A reason to stop that is shown to the administrator. */
export class DirectorySetupError extends Error {}

async function getGoogleConnection(
  ctx: Ctx,
  tenantId: string,
  connectionId: string,
  { fresh = false }: { fresh?: boolean } = {},
): Promise<Connection> {
  // The request's adapter serves connections from a cache. `fresh` reads the
  // database.
  const data = fresh ? getBaseData(ctx, ctx.env.data) : ctx.env.data;
  const connection = await data.connections.get(tenantId, connectionId);
  if (
    !connection ||
    connection.strategy !== Strategy.GOOGLE_APPS ||
    !connection.id
  ) {
    throw new DirectorySetupError("This setup link is not valid.");
  }
  return connection;
}

/** The Google consent page for the administrator who opened the setup link. */
export async function startDirectorySetup(
  ctx: Ctx,
  connectionId: string,
): Promise<string> {
  const tenantId = ctx.var.tenant_id;
  if (!tenantId) {
    throw new DirectorySetupError("This setup link is not valid.");
  }
  const connection = await getGoogleConnection(ctx, tenantId, connectionId);
  const { options } = connection;
  const scopes = googleDirectoryScopes(options);
  if (
    scopes.length === 0 ||
    !options.client_id ||
    !options.client_secret ||
    googleWorkspaceDomains(options).size === 0
  ) {
    throw new DirectorySetupError(
      "Directory access is not turned on for this connection.",
    );
  }

  const state = `${STATE_PREFIX}${nanoid(32)}`;
  const codeVerifier = generateCodeVerifier();
  // Same redirect_uri as the connection's logins: on the tenant's own host,
  // wherever the setup link was opened.
  const callbackUrl = await resolveConnectionCallbackUrl(
    ctx,
    connection,
    tenantId,
  );
  const url = await createGoogleClient(ctx, connection).createAuthorizationURL(
    state,
    codeVerifier,
    ["openid", "email", "profile", ...scopes],
  );
  url.searchParams.set("hd", hostedDomainHint(connection));
  // A refresh token is only given with both of these.
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");

  await ctx.env.data.codes.create(tenantId, {
    code_id: state,
    code_type: "directory_setup_state",
    connection_id: connectionId,
    code_verifier: codeVerifier,
    redirect_uri: callbackUrl,
    state: JSON.stringify({
      tenant_id: tenantId,
      target: consentTarget(options),
    } satisfies z.input<typeof setupStateSchema>),
    expires_at: new Date(Date.now() + STATE_TTL_MS).toISOString(),
  });
  return url.href;
}

export function isDirectorySetupState(state: string): boolean {
  return state.startsWith(STATE_PREFIX);
}

/**
 * Google's answer to the consent: check that it is the customer's own
 * administrator who gave all of it, and save the tokens on the connection.
 * Throws {@link DirectorySetupError} with the text for the administrator.
 */
export async function finishDirectorySetup(
  ctx: Ctx,
  params: { state: string; code?: string; error?: string },
): Promise<void> {
  const { codes, connections } = ctx.env.data;
  const row = await codes.get(
    ctx.var.tenant_id || "",
    params.state,
    "directory_setup_state",
  );
  const expired = new DirectorySetupError(
    "This setup has expired or was already completed. Open the setup link again.",
  );
  if (!row?.state || !row.connection_id || !row.code_verifier) throw expired;
  useStoredConnectionCallbackUrl(ctx, row.redirect_uri);
  const { tenant_id, target } = setupStateSchema.parse(JSON.parse(row.state));
  // Throws when the host belongs to another tenant.
  setTenantId(ctx, tenant_id);
  if (
    row.used_at ||
    row.expires_at <= new Date().toISOString() ||
    !(await codes.consume(tenant_id, params.state))
  ) {
    throw expired;
  }

  const connection = await getGoogleConnection(
    ctx,
    tenant_id,
    row.connection_id,
  );
  const log = (type: LogType, description: string, admin?: unknown) =>
    logMessage(ctx, tenant_id, {
      type,
      description,
      connection: connection.name,
      details: {
        connection_id: connection.id,
        strategy: connection.strategy,
        ...(typeof admin === "string" ? { administrator: admin } : {}),
      },
    });

  let administrator: unknown;
  try {
    if (params.error || !params.code) {
      throw new DirectorySetupError(
        "Google did not give access. Open the setup link again and allow the access that is asked for.",
      );
    }
    if (consentTarget(connection.options) !== target) {
      throw new DirectorySetupError(
        "The connection was changed during the setup. Open the setup link again.",
      );
    }

    const tokens = await createGoogleClient(
      ctx,
      connection,
    ).validateAuthorizationCode(params.code, row.code_verifier);

    const claims: Record<string, unknown> = {
      ...parseJWT(tokens.idToken())?.payload,
    };
    const refused = googleWorkspaceClaimsError(connection.options, claims);
    if (refused) {
      throw new DirectorySetupError(
        `${refused}. Sign in to Google as an administrator of that domain.`,
      );
    }
    administrator = claims.email;

    const granted = new Set(tokens.hasScopes() ? tokens.scopes() : []);
    const wanted = googleDirectoryScopes(connection.options);
    if (wanted.length === 0) {
      throw new DirectorySetupError(
        "Directory access is not turned on for this connection.",
      );
    }
    if (wanted.some((it) => !granted.has(it))) {
      throw new DirectorySetupError(
        "Some of the access was not given. Open the setup link again and allow everything that is asked for.",
      );
    }
    if (!tokens.hasRefreshToken()) {
      throw new DirectorySetupError(
        "Google gave no long-lived access. Open the setup link again.",
      );
    }

    // Anybody in the company can press "Allow". Only an administrator can
    // read the directory, and without this check an employee could replace a
    // working consent with a useless one.
    const directory = createGoogleDirectory({
      options: connection.options,
      getAccessToken: async () => tokens.accessToken(),
      deadline: Date.now() + 10_000,
    });
    try {
      await directory.listUsers({ limit: 1 });
      if (connection.options.api_enable_groups) {
        await directory.listGroups({ limit: 1 });
      }
    } catch (err) {
      if (!(err instanceof DirectorySourceError)) throw err;
      throw new DirectorySetupError(
        err.code === "credentials"
          ? `The directory could not be read with this account. ${err.message}`
          : `The directory could not be read. ${err.message}`,
      );
    }

    // The calls to Google take seconds, and the connection can be edited
    // meanwhile. Write onto it as it is now, only when the consent still fits
    // it, and only if nobody changes it between this read and the write.
    const changed = new DirectorySetupError(
      "The connection was changed during the setup. Open the setup link again.",
    );
    const current = await getGoogleConnection(
      ctx,
      tenant_id,
      row.connection_id,
      { fresh: true },
    );
    const currentScopes = googleDirectoryScopes(current.options);
    if (
      !current.updated_at ||
      consentTarget(current.options) !== target ||
      currentScopes.length === 0 ||
      currentScopes.some((it) => !granted.has(it))
    ) {
      throw changed;
    }
    const saved = await connections.update(
      tenant_id,
      row.connection_id,
      {
        options: {
          ...current.options,
          admin_access_token: tokens.accessToken(),
          admin_access_token_expiresin: tokens
            .accessTokenExpiresAt()
            .toISOString(),
          admin_refresh_token: tokens.refreshToken(),
        },
      },
      { updated_at: current.updated_at },
    );
    if (!saved) throw changed;
    log(
      LogTypes.SUCCESS_API_OPERATION,
      "Google Workspace administrator setup completed",
      administrator,
    );
  } catch (err) {
    const message =
      err instanceof DirectorySetupError
        ? err.message
        : err instanceof OAuth2RequestError
          ? `Google refused the request (${err.code}). Check the connection's client id and secret.`
          : undefined;
    log(
      LogTypes.FAILED_API_OPERATION,
      `Google Workspace administrator setup failed: ${
        message ?? (err instanceof Error ? err.message : "unknown error")
      }`,
      administrator,
    );
    throw new DirectorySetupError(
      message ?? "Something went wrong. Open the setup link again.",
    );
  }
}
