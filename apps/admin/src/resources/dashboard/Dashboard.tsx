import { useState } from "react";
import { ListBase, useGetList, useGetOne } from "ra-core";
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
import {
  DASHBOARD_QUERY_OPTIONS,
  useTenantClients,
  useTenantSettings,
} from "./queries";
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
        // Eight rows need no count of every log.
        queryOptions={{ meta: { includeTotals: false } }}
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
  const [settingUp, setSettingUp] = useState(false);
  // One day key, so the statistics query stays the same within a day.
  const to = format(new Date(), "yyyyMMdd");
  const from = format(subDays(new Date(), STATS_DAYS), "yyyyMMdd");

  // Each card reads its own query and shows as soon as that answers: the
  // counts don't wait for the statistics, which scan the logs.
  const statsQuery = useGetList<DailyStats & { id: string }>(
    "stats/daily",
    {
      pagination: { page: 1, perPage: 100 },
      sort: { field: "date", order: "ASC" },
      // The stats endpoint takes YYYYMMDD days.
      filter: { from, to },
    },
    DASHBOARD_QUERY_OPTIONS,
  );
  const usersQuery = useGetList(
    "users",
    {
      pagination: { page: 1, perPage: 1 },
      sort: { field: "user_id", order: "DESC" },
      filter: {},
    },
    DASHBOARD_QUERY_OPTIONS,
  );
  const activeQuery = useGetOne<{ id: string; count: number }>(
    "stats/active-users",
    { id: "count" },
    DASHBOARD_QUERY_OPTIONS,
  );
  const clientsQuery = useTenantClients();
  const settingsQuery = useTenantSettings();

  const stats: DailyStats[] = statsQuery.data ?? [];
  // Expected where analytics is not set up: say so on the chart rather than
  // drawing an empty month.
  const statsUnavailable = statsQuery.isError;
  const users = usersQuery.isError ? undefined : usersQuery.total;

  // Counted as the getting-started card counts them, so a new tenant does
  // not show "2 applications" next to "Create an application".
  let clients: number | undefined;
  let builtInClients: number | undefined;
  if (clientsQuery.data) {
    const total = clientsQuery.total ?? clientsQuery.data.length;
    if (settingsQuery.data) {
      const defaultClientId = settingsQuery.data.default_client_id;
      builtInClients = clientsQuery.data.filter(
        (c) => !isOwnApplication(c, defaultClientId),
      ).length;
      clients = total - builtInClients;
    } else {
      clients = total;
    }
  }
  const clientsLoading =
    clientsQuery.isPending || (settingsQuery.isPending && !!clientsQuery.data);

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
        loading={usersQuery.isPending}
        progress={{ users }}
        onShownChange={setSettingUp}
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatsCard
          title="Users"
          icon={Users}
          to="/users"
          value={users}
          change={statsQuery.data ? signups.change : null}
          hint={
            statsQuery.data
              ? `${signups.current.toLocaleString()} signups in the last 30 days`
              : undefined
          }
          loading={usersQuery.isPending}
        />
        <StatsCard
          title="Active users"
          icon={UserCheck}
          to="/users"
          value={activeQuery.data?.count}
          hint="Signed in during the last 30 days"
          loading={activeQuery.isPending}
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
          loading={statsQuery.isPending}
        />
        <StatsCard
          title="Applications"
          icon={AppWindow}
          to="/clients"
          value={clients}
          hint={
            builtInClients
              ? `Plus ${builtInClients} created with the tenant`
              : undefined
          }
          loading={clientsLoading}
        />
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          <ActivityChart
            stats={stats}
            loading={statsQuery.isPending}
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
