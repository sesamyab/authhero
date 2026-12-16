import { Link } from "react-router-dom";
import { useGetList, useGetOne } from "ra-core";
import {
  DASHBOARD_QUERY_OPTIONS,
  useCustomDomains,
  useTenantSettings,
} from "./queries";
import { ChevronRight } from "lucide-react";
import { differenceInDays } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge, type StatusTone } from "@/components/StatusBadge";

/** One row of the checklist: what it checks, how it stands, where to fix it. */
export interface HealthCheck {
  key: string;
  label: string;
  tone: StatusTone;
  status: string;
  to: string;
}

/** A signing key older than this should be rotated. */
const KEY_MAX_AGE_DAYS = 180;

type Rec = Record<string, unknown>;

export function customDomainCheck(domains: Rec[]): HealthCheck {
  const base = { key: "domain", label: "Custom domain", to: "/custom-domains" };
  if (domains.length === 0)
    return { ...base, tone: "neutral", status: "Not set up" };
  return domains.some((d) => d.status === "ready")
    ? { ...base, tone: "success", status: "Verified" }
    : { ...base, tone: "warning", status: "Pending" };
}

export function emailProviderCheck(provider: Rec): HealthCheck {
  const base = {
    key: "email",
    label: "Email provider",
    to: "/email-providers",
  };
  if (!provider.name) return { ...base, tone: "warning", status: "Not set up" };
  return provider.enabled === false
    ? { ...base, tone: "warning", status: "Disabled" }
    : { ...base, tone: "success", status: "Set up" };
}

export function mfaCheck(settings: Rec): HealthCheck {
  const base = { key: "mfa", label: "Multi-factor authentication", to: "/mfa" };
  const factors = ((settings.mfa as Rec | undefined)?.factors ?? {}) as Rec;
  const on = Object.values(factors).filter((v) => v === true).length;
  return on > 0
    ? {
        ...base,
        tone: "success",
        status: `${on} factor${on === 1 ? "" : "s"} on`,
      }
    : { ...base, tone: "warning", status: "Off" };
}

export function attackProtectionCheck(protection: Rec): HealthCheck {
  const base = {
    key: "attack",
    label: "Attack protection",
    to: "/attack-protection",
  };
  const parts = [
    "brute_force_protection",
    "breached_password_detection",
    "suspicious_ip_throttling",
  ];
  const on = parts.filter(
    (p) => (protection[p] as Rec | undefined)?.enabled === true,
  ).length;
  if (on === parts.length) return { ...base, tone: "success", status: "On" };
  return on === 0
    ? { ...base, tone: "warning", status: "Off" }
    : { ...base, tone: "warning", status: `${on} of ${parts.length} on` };
}

/** How soon an expiring signing key should be rotated. */
const KEY_EXPIRY_WARNING_DAYS = 30;

export function signingKeyCheck(keys: Rec[], now = new Date()): HealthCheck {
  const base = { key: "keys", label: "Signing key", to: "/signing-keys" };
  const current = keys.find((k) => k.current);
  if (!current) return { ...base, tone: "warning", status: "No current key" };
  // The age of the key when the server says when it took over, otherwise
  // how long its certificate has left.
  if (current.current_since) {
    const age = differenceInDays(now, new Date(String(current.current_since)));
    return {
      ...base,
      tone: age > KEY_MAX_AGE_DAYS ? "warning" : "success",
      status: age < 1 ? "Rotated today" : `${age} days old`,
    };
  }
  if (current.expires_at) {
    const left = differenceInDays(new Date(String(current.expires_at)), now);
    if (left < 0) return { ...base, tone: "danger", status: "Expired" };
    return {
      ...base,
      tone: left < KEY_EXPIRY_WARNING_DAYS ? "warning" : "success",
      status: `Expires in ${left} days`,
    };
  }
  return { ...base, tone: "success", status: "Active" };
}

/** How many checks need attention, or that none do. */
export function healthSummary(
  checks: HealthCheck[],
  { settingUp = false }: { settingUp?: boolean } = {},
): {
  tone: StatusTone;
  label: string;
} {
  const open = checks.filter(
    (c) => c.tone === "warning" || c.tone === "danger",
  ).length;
  if (open === 0) return { tone: "success", label: "All good" };
  // A tenant still being set up has not turned these on yet; that is a
  // to-do, not a problem. Something broken (danger) still says so.
  if (settingUp && !checks.some((c) => c.tone === "danger")) {
    return { tone: "neutral", label: `${open} recommended` };
  }
  return {
    tone: checks.some((c) => c.tone === "danger") ? "danger" : "warning",
    label: `${open} need${open === 1 ? "s" : ""} attention`,
  };
}

function HealthSummary({
  checks,
  settingUp,
}: {
  checks: HealthCheck[];
  settingUp?: boolean;
}) {
  const { tone, label } = healthSummary(checks, { settingUp });
  return <StatusBadge tone={tone}>{label}</StatusBadge>;
}

/** A check's answer: its query, and the row it makes once loaded. */
interface Source {
  query: { isPending: boolean; isError: boolean };
  check: () => HealthCheck;
}

/**
 * How the tenant's security and delivery setup stands, each row linking to
 * the page that changes it. A check the admin can't read (most often a
 * missing permission) is left out rather than shown as a problem. Settings
 * and custom domains come from the dashboard's shared queries, so this card
 * adds no request for them.
 */
export function TenantHealth({
  settingUp = false,
}: {
  /** The tenant is still working through Get started. */
  settingUp?: boolean;
} = {}) {
  const domains = useCustomDomains();
  const settings = useTenantSettings();
  const email = useGetOne<Rec & { id: string }>(
    "email-providers",
    { id: "email-providers" },
    DASHBOARD_QUERY_OPTIONS,
  );
  const attack = useGetOne<Rec & { id: string }>(
    "attack-protection",
    { id: "attack-protection" },
    DASHBOARD_QUERY_OPTIONS,
  );
  const keys = useGetList<Rec & { id: string }>(
    "signing-keys",
    {
      pagination: { page: 1, perPage: 100 },
      sort: { field: "id", order: "ASC" },
      filter: { type: "jwt_signing" },
    },
    DASHBOARD_QUERY_OPTIONS,
  );

  const sources: Source[] = [
    {
      query: domains,
      check: () => customDomainCheck((domains.data ?? []) as Rec[]),
    },
    { query: email, check: () => emailProviderCheck(email.data as Rec) },
    { query: settings, check: () => mfaCheck(settings.data as Rec) },
    {
      query: attack,
      check: () => attackProtectionCheck(attack.data as Rec),
    },
    {
      query: keys,
      check: () => signingKeyCheck((keys.data ?? []) as Rec[]),
    },
  ];
  // Shown once every answer is in, so rows don't jump into place.
  const checks = sources.some((s) => s.query.isPending)
    ? undefined
    : sources.filter((s) => !s.query.isError).map((s) => s.check());

  if (checks && checks.length === 0) return null;

  return (
    <Card className="gap-2">
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle className="text-base font-semibold">Tenant health</CardTitle>
        {checks ? (
          <HealthSummary checks={checks} settingUp={settingUp} />
        ) : null}
      </CardHeader>
      <CardContent className="px-3">
        {!checks ? (
          <div className="flex flex-col gap-3 px-3 py-2">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-5 w-full" />
            ))}
          </div>
        ) : (
          <ul className="flex flex-col">
            {checks.map((check) => (
              <li key={check.key}>
                <Link
                  to={check.to}
                  className="flex items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-muted"
                >
                  <span className="flex-1">{check.label}</span>
                  <StatusBadge tone={check.tone}>{check.status}</StatusBadge>
                  <ChevronRight className="size-4 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
