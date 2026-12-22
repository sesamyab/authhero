import { useDataProvider, useRecordContext } from "ra-core";
import { LogIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTenantId } from "@/TenantContext";
import type { AuthHeroDataProvider } from "../../auth0DataProvider";
import { getClientShape } from "./shape";
import { resolveApiBase, resolveTenantApiBase } from "@/dataProvider";
import { getSelectedDomainFromStorage } from "@/utils/domainUtils";
import { getConfigValue } from "@/utils/runtimeConfig";
import { findTenantHostUrl } from "./tenant-host";

interface CustomDomainRecord {
  id: string;
  domain: string;
  primary?: boolean;
  status?: string;
}

// Same precedence as the admin's root: the configured domain, else the one
// picked in the domain selector.
export function getAdminDomain(): string | undefined {
  return (
    getConfigValue("domain") || getSelectedDomainFromStorage() || undefined
  );
}

// The tenant's API base, with its subdomain when the domain config uses them.
// The auth server behind it also serves /authorize, so it is the last resort
// for a login. Connection callback and SCIM URLs are built on it too.
export function getTokenBaseUrl(tenantId: string): string | null {
  return tokenBaseUrlFor(tenantId, getAdminDomain());
}

function tokenBaseUrlFor(
  tenantId: string,
  adminDomain: string | undefined,
): string | null {
  const base = resolveTenantApiBase(tenantId, adminDomain);
  return base ? base.replace(/\/+$/, "") : null;
}

// `/u2/info` is deprecated, but it is the only address accepted by every server
// this admin may be connected to: AuthHero 10 releases before the login moved to
// `/u` refuse `/u/info` as an unregistered `redirect_uri`. Change this when
// those releases are no longer supported, and before `/u2` is removed.
export function buildAuthorizeUrl(baseUrl: string, clientId: string): string {
  return `${baseUrl}/authorize?client_id=${clientId}&redirect_uri=${baseUrl}/u2/info&scope=profile%20email%20openid&state=1234&response_type=code&prompt=login`;
}

// Resolve the login base URL lazily, on click. Listing custom domains returns
// the stale DB row (status stays "pending" until something syncs it), whereas
// getOne hits the Cloudflare-backed path that refreshes status and writes back
// "ready" — so we only learn the real status by fetching the domain itself.
export async function resolveCustomBaseUrl(
  dataProvider: AuthHeroDataProvider,
): Promise<string | null> {
  const { data } = await dataProvider.getList<CustomDomainRecord>(
    "custom-domains",
    {
      pagination: { page: 1, perPage: 100 },
      sort: { field: "domain", order: "ASC" },
      filter: {},
    },
  );
  const candidate = data.find((d) => d.primary) ?? data[0];
  if (!candidate) return null;

  const { data: fresh } = await dataProvider.getOne<CustomDomainRecord>(
    "custom-domains",
    { id: candidate.id },
  );
  return fresh.status === "ready" && fresh.domain
    ? `https://${fresh.domain}`
    : null;
}

/**
 * Where a tenant's login is tried: its ready custom domain, else its own host
 * under the issuer when that answers, else the tenant's API base. Shared by
 * the application's button and the dashboard so they always agree.
 */
export async function resolveLoginBaseUrl(
  dataProvider: AuthHeroDataProvider,
  tenantId: string | undefined,
): Promise<string | null> {
  // Read once: the selection can change while the lookups below are running,
  // and one login must not mix two installations.
  const adminDomain = getAdminDomain();
  try {
    const customBaseUrl = await resolveCustomBaseUrl(dataProvider);
    if (customBaseUrl) return customBaseUrl;
  } catch {
    // No access to custom domains, or the lookup failed.
  }
  if (!tenantId) return null;
  const tenantHostUrl = await findTenantHostUrl(
    tenantId,
    resolveApiBase(adminDomain),
  );
  return tenantHostUrl ?? tokenBaseUrlFor(tenantId, adminDomain);
}

export function ClientLoginButton() {
  const record = useRecordContext<{
    id: string;
    app_type?: string;
    client_metadata?: Record<string, unknown> | null;
  }>();
  const dataProvider = useDataProvider<AuthHeroDataProvider>();
  const tenantId = useTenantId();
  // Machine-to-Machine clients have no login flow to try.
  if (!record || !getClientShape(record).isInteractive) return null;

  const clientId = record.id;

  const openLogin = async (win: Window | null) => {
    const baseUrl = await resolveLoginBaseUrl(dataProvider, tenantId);
    if (!baseUrl) {
      win?.close();
      return;
    }

    const url = buildAuthorizeUrl(baseUrl, clientId);
    if (win) win.location.href = url;
    else window.open(url, "_blank", "noopener,noreferrer");
  };

  return (
    <Button
      variant="outline"
      size="sm"
      type="button"
      onClick={() => {
        // Open synchronously so the popup blocker treats this as user-initiated,
        // then redirect once we've resolved the real base URL.
        const win = window.open("about:blank", "_blank");
        if (win) win.opener = null;
        void openLogin(win);
      }}
    >
      <LogIn className="mr-2 h-4 w-4" />
      Try login
    </Button>
  );
}
