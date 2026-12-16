import { useEffect, useState } from "react";
import { ListBase, useDataProvider } from "ra-core";
import { LogsTable } from "@/resources/logs/LogsTable";
import { Link } from "react-router-dom";
import { format, subDays } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { GettingStarted, isOwnApplication } from "./GettingStarted";
import { PageHeader } from "@/components/PageHeader";
import {
  AppWindow,
  LogIn,
  UserCheck,
  Users,
  type LucideIcon,
} from "lucide-react";
import { TableEmpty } from "@/components/TableEmpty";
import { ActivityChart, type DailyStats } from "./ActivityChart";
import { TenantHealth } from "./TenantHealth";
import { TenantInfo } from "./TenantInfo";
import { TrendText, periodChange } from "./trend";

/** How many log entries recent activity shows. */
const RECENT_LOGS = 8;

/** How many days of statistics to load: the chart's longest period. */
const STATS_DAYS = 90;

function StatsCard({
  title,
  value,
  hint,
  change,
  icon: Icon,
  to,
  loading,
}: {
  title: string;
  value?: number;
  /** A line under the number, such as what it counts. */
  hint?: string;
  /** The change from the previous period, in percent, before the hint. */
  change?: number | null;
  icon: LucideIcon;
  to: string;
  loading?: boolean;
}) {
  return (
    <Link to={to} className="group rounded-xl focus-visible:outline-none">
      <Card className="h-full gap-2 transition-colors group-hover:border-foreground/20 group-focus-visible:ring-2 group-focus-visible:ring-ring">
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <CardTitle className="text-sm font-medium text-muted-foreground">
            {title}
          </CardTitle>
          <Icon className="size-4 text-muted-foreground" aria-hidden />
        </CardHeader>
        <CardContent className="flex flex-col gap-1">
          {loading ? (
            <Skeleton className="h-9 w-24" />
          ) : (
            <div className="text-3xl font-bold leading-none tracking-[-0.03em] tabular-nums">
              {value != null ? value.toLocaleString() : "—"}
            </div>
          )}
          <p className="flex min-h-4 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            {loading ? null : (
              <>
                {change != null ? <TrendText change={change} /> : null}
                {hint}
              </>
            )}
          </p>
        </CardContent>
      </Card>
    </Link>
  );
}

/**
 * The newest log entries in the same table as the Logs page, so an entry
 * reads and opens the same way here as there. Its own storeKey keeps the
 * Logs page's column choices apart.
 */
function RecentActivity() {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-lg font-bold">Recent activity</h3>
        <Link
          to="/logs"
          className="text-sm font-semibold underline-offset-2 hover:underline"
        >
          View all logs
        </Link>
      </div>
      <ListBase
        resource="logs"
        perPage={RECENT_LOGS}
        sort={{ field: "date", order: "DESC" }}
        disableSyncWithLocation
        storeKey="dashboard.logs"
      >
        <LogsTable
          bulkActionButtons={false}
          storeKey="dashboard.logs"
          empty={
            <TableEmpty
              title="No activity yet"
              description="Logins, signups and changes to this tenant will show here."
            />
          }
        />
      </ListBase>
    </section>
  );
}

export function Dashboard() {
  const dataProvider = useDataProvider();
  const [stats, setStats] = useState<DailyStats[]>([]);
  const [counts, setCounts] = useState<{
    users?: number;
    /** Applications the tenant created itself. */
    clients?: number;
    /** Applications created with the tenant, such as its Default App. */
    builtInClients?: number;
    activeUsers?: number;
  }>({});
  const [settingUp, setSettingUp] = useState(false);
  const [loading, setLoading] = useState(true);
  const [statsUnavailable, setStatsUnavailable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const to = new Date();
        const from = subDays(to, STATS_DAYS);
        // Settled together, so a failing statistics request (analytics not
        // configured, for one) does not cost the counts, which the
        // getting-started card needs.
        const [statsRes, usersRes, clientsRes, activeRes, settingsRes] =
          await Promise.allSettled([
            dataProvider.getList("stats/daily", {
              pagination: { page: 1, perPage: 100 },
              sort: { field: "date", order: "ASC" },
              // The stats endpoint takes YYYYMMDD days.
              filter: {
                from: format(from, "yyyyMMdd"),
                to: format(to, "yyyyMMdd"),
              },
            }),
            dataProvider.getList("users", {
              pagination: { page: 1, perPage: 1 },
              sort: { field: "user_id", order: "DESC" },
              filter: {},
            }),
            dataProvider.getList("clients", {
              pagination: { page: 1, perPage: 100 },
              sort: { field: "id", order: "ASC" },
              filter: {},
            }),
            dataProvider.getOne<{ id: string; count: number }>(
              "stats/active-users",
              { id: "count" },
            ),
            dataProvider.getOne<{ id: string; default_client_id?: string }>(
              "settings",
              { id: "settings" },
            ),
          ]);
        if (cancelled) return;
        if (statsRes.status === "fulfilled") {
          setStats((statsRes.value.data as DailyStats[]) || []);
        } else {
          // Expected where analytics is not set up: say so on the charts
          // rather than drawing an empty month.
          setStatsUnavailable(true);
        }
        // Counted as the getting-started card counts them, so a new tenant
        // does not show "2 applications" next to "Create an application".
        let clients: number | undefined;
        let builtInClients: number | undefined;
        if (clientsRes.status === "fulfilled") {
          const total = clientsRes.value.total ?? clientsRes.value.data.length;
          if (settingsRes.status === "fulfilled") {
            const defaultClientId = settingsRes.value.data.default_client_id;
            builtInClients = clientsRes.value.data.filter(
              (c) =>
                !isOwnApplication(
                  c as { client_id?: string; app_type?: string },
                  defaultClientId,
                ),
            ).length;
            clients = total - builtInClients;
          } else {
            clients = total;
          }
        }
        setCounts({
          users:
            usersRes.status === "fulfilled" ? usersRes.value.total : undefined,
          clients,
          builtInClients,
          activeUsers:
            activeRes.status === "fulfilled"
              ? activeRes.value.data.count
              : undefined,
        });
      } catch (err) {
        console.error("Dashboard load failed", err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [dataProvider]);

  // The cards sum the last 30 days; the chart switches between periods.
  const logins = periodChange(stats, "logins");
  const signups = periodChange(stats, "signups");

  return (
    <div className="flex flex-col gap-6 py-2">
      <PageHeader
        className="my-0"
        title="Dashboard"
        description="An overview of this tenant: totals, recent activity and setup"
        actions={
          // Get started leads with the same step; one way in is enough.
          settingUp ? undefined : (
            <Button asChild>
              <Link to="/clients/create">Create application</Link>
            </Button>
          )
        }
      />
      <GettingStarted
        loading={loading}
        progress={{ users: counts.users }}
        onShownChange={setSettingUp}
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatsCard
          title="Users"
          icon={Users}
          to="/users"
          value={counts.users}
          change={statsUnavailable ? null : signups.change}
          hint={
            statsUnavailable
              ? undefined
              : `${signups.current.toLocaleString()} signups in the last 30 days`
          }
          loading={loading}
        />
        <StatsCard
          title="Active users"
          icon={UserCheck}
          to="/users"
          value={counts.activeUsers}
          hint="Signed in during the last 30 days"
          loading={loading}
        />
        <StatsCard
          title="Logins"
          icon={LogIn}
          to="/analytics"
          value={statsUnavailable ? undefined : logins.current}
          change={statsUnavailable ? null : logins.change}
          hint={
            logins.change != null
              ? "vs the previous 30 days"
              : "In the last 30 days"
          }
          loading={loading}
        />
        <StatsCard
          title="Applications"
          icon={AppWindow}
          to="/clients"
          value={counts.clients}
          hint={
            counts.builtInClients
              ? `Plus ${counts.builtInClients} created with the tenant`
              : undefined
          }
          loading={loading}
        />
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          <ActivityChart
            stats={stats}
            loading={loading}
            unavailable={statsUnavailable}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <TenantHealth settingUp={settingUp} />
          <TenantInfo />
        </div>
      </div>
      <RecentActivity />
    </div>
  );
}
