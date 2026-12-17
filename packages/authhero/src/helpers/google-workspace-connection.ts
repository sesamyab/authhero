import { Context } from "hono";
import {
  Connection,
  ConnectionInsert,
  Strategy,
} from "@authhero/adapter-interfaces";
import { managementError } from "../errors/management-api-error";
import { Bindings, Variables } from "../types";
import { buildTenantUrl } from "./tenant-base-url";
import { listAllTenantConnections } from "./database-connection-scope";
import {
  consentTarget,
  enforcedDomains,
  googleWorkspaceDomains,
} from "./google-workspace";

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;
type ConnectionOptions = Connection["options"];

const badRequest = (message: string) =>
  managementError(400, message, "invalid_body");

/**
 * The options to store for a `google-apps` connection. `options` has the kept
 * values of the stored connection filled in.
 */
export async function resolveGoogleWorkspaceOptions(
  ctx: Ctx,
  tenantId: string,
  options: ConnectionOptions,
  previous?: Connection,
): Promise<ConnectionOptions> {
  const resolved = { ...options };

  // Without a domain nobody can sign in, as any Google account would.
  if (googleWorkspaceDomains(resolved).size === 0) {
    throw badRequest(
      "A Google Workspace connection needs the customer's domain in options.domain",
    );
  }
  if (resolved.api_enable_groups && !resolved.api_enable_users) {
    throw badRequest(
      "options.api_enable_groups needs options.api_enable_users",
    );
  }

  resolved.enforced_domains = await resolveEnforcedDomains(
    ctx,
    tenantId,
    resolved,
    previous,
  );

  if (!previous) return resolved;

  // The id format of existing users would change with it.
  const userIdSource = !!previous.options.map_user_id_to_id;
  if (
    resolved.map_user_id_to_id !== undefined &&
    resolved.map_user_id_to_id !== userIdSource
  ) {
    throw badRequest(
      "options.map_user_id_to_id can only be set when the connection is created",
    );
  }
  resolved.map_user_id_to_id = previous.options.map_user_id_to_id;

  const turnedOff = (["api_enable_users", "api_enable_groups"] as const).filter(
    (field) => previous.options[field] && !resolved[field],
  );
  if (turnedOff.length > 0 && previous.id) {
    const provisioning = await ctx.env.data.directoryProvisionings?.get(
      tenantId,
      previous.id,
    );
    if (provisioning && turnedOff.includes("api_enable_users")) {
      throw badRequest(
        "options.api_enable_users can't be turned off while directory provisioning is enabled on the connection",
      );
    }
    if (provisioning && provisioning.synchronize_groups !== "off") {
      throw badRequest(
        "options.api_enable_groups can't be turned off while directory provisioning synchronizes groups",
      );
    }
  }

  // The consent was given for another Google client or domain, or the
  // directory is no longer to be read at all. Only the setup writes a new one.
  if (
    consentTarget(resolved) !== consentTarget(previous.options) ||
    !resolved.api_enable_users
  ) {
    delete resolved.admin_access_token;
    delete resolved.admin_access_token_expiresin;
    delete resolved.admin_refresh_token;
  }
  return resolved;
}

/**
 * `enforced_domains` to store. Options are replaced as a whole on an update,
 * so a client that doesn't know the field would turn the enforcement off
 * without noticing: leaving it out keeps it, and `[]` turns it off.
 */
async function resolveEnforcedDomains(
  ctx: Ctx,
  tenantId: string,
  options: ConnectionOptions,
  previous?: Connection,
): Promise<string[] | undefined> {
  if (options.enforced_domains === undefined) {
    if (!previous?.options.enforced_domains) return undefined;
    options = {
      ...options,
      enforced_domains: previous.options.enforced_domains,
    };
  }
  const enforced = enforcedDomains(options);

  const own = googleWorkspaceDomains(options);
  const foreign = enforced.filter((domain) => !own.has(domain));
  if (foreign.length > 0) {
    throw badRequest(
      `options.enforced_domains can only have the connection's own domains: ${foreign.join(", ")}`,
    );
  }

  if (enforced.length > 0) {
    const taken = (
      await listAllTenantConnections(ctx.env.data.connections, tenantId)
    ).find(
      (it) =>
        it.strategy === Strategy.GOOGLE_APPS &&
        it.id !== previous?.id &&
        enforcedDomains(it.options).some((domain) => enforced.includes(domain)),
    );
    if (taken) {
      throw badRequest(
        `A domain in options.enforced_domains is already enforced by the connection ${taken.name}`,
      );
    }
  }
  return enforced;
}

/** Only `google-apps` connections enforce domains; anywhere else it would do nothing. */
export function assertEnforcementSupported(
  strategy: string,
  options: ConnectionOptions | undefined,
): void {
  if (strategy !== Strategy.GOOGLE_APPS && options?.enforced_domains?.length) {
    throw badRequest(
      "options.enforced_domains is only supported on google-apps connections",
    );
  }
}

/**
 * User ids, the link between users and their connection, and directory
 * provisioning all depend on these.
 */
export function assertGoogleWorkspaceIdentity(
  previous: Connection,
  update: Partial<ConnectionInsert>,
): void {
  if (previous.strategy !== Strategy.GOOGLE_APPS) return;
  for (const field of ["name", "strategy"] as const) {
    if (update[field] !== undefined && update[field] !== previous[field]) {
      throw badRequest(
        `The ${field} of a Google Workspace connection can't be changed`,
      );
    }
  }
}

/**
 * Adds `provisioning_ticket_url`, the link the customer's administrator opens
 * to give access to the directory. It holds no secret: it only starts a
 * consent, and the callback checks who gave it.
 */
export async function withSetupUrls(
  ctx: Ctx,
  tenantId: string,
  connections: Connection[],
): Promise<Connection[]> {
  if (!connections.some((it) => it.strategy === Strategy.GOOGLE_APPS)) {
    return connections;
  }
  // On the tenant's own host: `tenantMiddleware` resolves the tenant from it,
  // and the consent's redirect_uri then matches the one its logins use.
  return Promise.all(
    connections.map(async (connection) => {
      if (connection.strategy !== Strategy.GOOGLE_APPS || !connection.id) {
        return connection;
      }
      const provisioning_ticket_url = await buildTenantUrl(
        ctx,
        tenantId,
        `p/google-apps/${encodeURIComponent(connection.id)}`,
      );
      return { ...connection, provisioning_ticket_url };
    }),
  );
}
