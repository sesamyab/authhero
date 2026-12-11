import {
  isDatabaseConnectionStrategy,
  promptSettingSchema,
} from "@authhero/adapter-interfaces";
import type { DataAdapters } from "@authhero/adapter-interfaces";

export type LoginRoutePrefix = "/u" | "/u2";

type ClientLike = {
  client_metadata?: Record<string, unknown> | null;
  tenant?: { flags?: { universal_login_version?: string } | null } | null;
};

/**
 * Picks the universal login a client uses.
 *
 * Every client uses the widget login (/u2) unless it is explicitly pinned to
 * the deprecated classic login (/u). A client can override the tenant with
 * `client_metadata.universal_login_version` ("1" → /u, "2" → /u2). Without an
 * override the tenant flag `flags.universal_login_version` decides: "1" → /u,
 * "2" or unset → /u2.
 *
 * @deprecated The classic login (/u) is removed in 1.0, together with this
 * setting.
 */
export function resolveLoginRoutePrefix(client: ClientLike): LoginRoutePrefix {
  const override = client.client_metadata?.universal_login_version;
  if (override === "2") return "/u2";
  if (override === "1") return "/u";
  return client.tenant?.flags?.universal_login_version === "1" ? "/u" : "/u2";
}

/**
 * The first login screen for a client: `/login/identifier`, or on /u2 the
 * combined `/login` screen when the tenant turned `identifier_first` off and
 * the client has a password connection. Falls back to the identifier screen
 * if the prompt settings can't be read.
 */
export async function resolveLoginEntryPath(
  data: Pick<DataAdapters, "promptSettings">,
  client: {
    tenant: { id: string };
    connections: Array<{ strategy: string }>;
  } & ClientLike,
): Promise<string> {
  const prefix = resolveLoginRoutePrefix(client);
  if (prefix === "/u2") {
    try {
      const settings = promptSettingSchema.parse(
        (await data.promptSettings.get(client.tenant.id)) || {},
      );
      const hasPasswordConnection = client.connections.some((c) =>
        isDatabaseConnectionStrategy(c.strategy),
      );
      if (settings.identifier_first === false && hasPasswordConnection) {
        return `${prefix}/login`;
      }
    } catch {
      // fall back to the identifier screen
    }
  }
  return `${prefix}/login/identifier`;
}

/**
 * RFC 9745 `Deprecation` header value: the date the classic login was
 * deprecated (2026-12-10T00:00:00Z) as a Structured Header Date.
 */
export const CLASSIC_LOGIN_DEPRECATION_HEADER = "@1796860800";

// Bounded so the set can't grow without limit in a long-lived isolate.
const MAX_WARNED_TENANTS = 1000;
const warnedTenants = new Set<string>();

/**
 * Logs, once per tenant per isolate, that a request was served by the
 * deprecated classic login at /u. Pass only a tenant id that has been
 * validated (e.g. through a loaded login session).
 */
export function warnClassicLoginUsed(tenantId: string) {
  if (warnedTenants.has(tenantId)) return;
  if (warnedTenants.size >= MAX_WARNED_TENANTS) warnedTenants.clear();
  warnedTenants.add(tenantId);
  console.warn(
    `[authhero] Tenant ${tenantId} is using the deprecated classic login at /u, which is removed in 1.0. Clear flags.universal_login_version and client_metadata.universal_login_version (or set them to "2") to move to /u2. See https://docs.authhero.net/customization/login-version`,
  );
}
