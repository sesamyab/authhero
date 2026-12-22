import { Link } from "react-router-dom";
import { useDataProvider } from "ra-core";
import { useQuery } from "@tanstack/react-query";
import { LogIn, Palette, Settings } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { IdValue } from "@/components/IdField";
import { useTenantId } from "@/TenantContext";
import type { AuthHeroDataProvider } from "@/auth0DataProvider";
import {
  buildAuthorizeUrl,
  getAdminDomain,
  resolveLoginBaseUrl,
} from "@/resources/clients/login-button";
import { DASHBOARD_QUERY_OPTIONS, useTenantSettings } from "./queries";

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
  const dataProvider = useDataProvider<AuthHeroDataProvider>();
  const settings = useTenantSettings();
  // The same lookup as Try login on an application. Nothing is shown until it
  // answers, so a link never points at a host that is about to change.
  const { data: loginBase } = useQuery({
    queryKey: ["login-base-url", getAdminDomain() ?? "", tenantId ?? ""],
    queryFn: () => resolveLoginBaseUrl(dataProvider, tenantId),
    ...DASHBOARD_QUERY_OPTIONS,
  });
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
