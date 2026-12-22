import { useDataProvider, useRecordContext } from "ra-core";
import { LogIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTenantId } from "@/TenantContext";
import type { AuthHeroDataProvider } from "../../auth0DataProvider";
import { getClientShape } from "./shape";
import { resolveTenantApiBase } from "@/dataProvider";
import { getSelectedDomainFromStorage } from "@/utils/domainUtils";
import { getConfigValue } from "@/utils/runtimeConfig";

interface CustomDomainRecord {
  id: string;
  domain: string;
  primary?: boolean;
  status?: string;
}

// The auth server the admin is connected to also serves /authorize, so the
// tenant's API base (with its subdomain when the domain config uses them) is
// the login base when the tenant has no ready custom domain.
export function getTokenBaseUrl(tenantId: string): string | null {
  // Same precedence as the admin's root: the configured domain, else the one
  // picked in the domain selector.
  const domain = getConfigValue("domain") || getSelectedDomainFromStorage();
  const base = resolveTenantApiBase(tenantId, domain || undefined);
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
    const fallback = tenantId ? getTokenBaseUrl(tenantId) : null;
    let baseUrl = fallback;
    try {
      const customBaseUrl = await resolveCustomBaseUrl(dataProvider);
      if (customBaseUrl) baseUrl = customBaseUrl;
    } catch {
      // Fall back to the token base URL if the domain lookup fails.
    }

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
      Login
    </Button>
  );
}
