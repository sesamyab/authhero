import { Link } from "react-router-dom";
import { useGetOne } from "ra-core";
import { LogIn, Palette, Settings } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { IdValue } from "@/components/IdField";
import { useTenantId } from "@/TenantContext";
import {
  buildAuthorizeUrl,
  getTokenBaseUrl,
} from "@/resources/clients/login-button";
import {
  DASHBOARD_QUERY_OPTIONS,
  useCustomDomains,
  useTenantSettings,
} from "./queries";

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate">{children}</span>
    </div>
  );
}

/**
 * Where the tenant lives: its ID, the domain its login runs on, and links
 * to try that login, its branding and its settings.
 */
export function TenantInfo() {
  const tenantId = useTenantId();
  const fallbackBase = tenantId ? getTokenBaseUrl(tenantId) : null;
  const settings = useTenantSettings();
  const domains = useCustomDomains();
  // The primary domain, as Try login on an application picks it; asked again
  // on its own because the list may hold a status that has since changed.
  const candidate =
    domains.data?.find((d) => d.primary) ?? domains.data?.[0] ?? undefined;
  const { data: fresh } = useGetOne<{
    id: string;
    domain?: string;
    status?: string;
  }>(
    "custom-domains",
    { id: candidate?.id ?? "" },
    { ...DASHBOARD_QUERY_OPTIONS, enabled: !!candidate },
  );
  const loginBase =
    fresh?.status === "ready" && fresh.domain
      ? `https://${fresh.domain}`
      : fallbackBase;
  const defaultClientId = settings.data?.default_client_id || undefined;

  const loginHost = loginBase ? new URL(loginBase).host : null;

  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className="text-base font-semibold">Tenant</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {tenantId ? (
          <Row label="Tenant ID">
            <IdValue value={tenantId} />
          </Row>
        ) : null}
        <Row label="Login domain">
          <span className="font-mono text-xs">{loginHost ?? "—"}</span>
        </Row>
        <div className="mt-1 flex flex-wrap gap-2">
          {loginBase && defaultClientId ? (
            <Button variant="outline" size="sm" asChild>
              <a
                href={buildAuthorizeUrl(loginBase, defaultClientId)}
                target="_blank"
                rel="noopener noreferrer"
              >
                <LogIn className="size-4" />
                Try login
              </a>
            </Button>
          ) : null}
          <Button variant="outline" size="sm" asChild>
            <Link to="/branding">
              <Palette className="size-4" />
              Branding
            </Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link to="/settings">
              <Settings className="size-4" />
              Settings
            </Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
