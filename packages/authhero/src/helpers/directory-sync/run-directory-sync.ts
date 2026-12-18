import { Hono } from "hono";
import { useProvisioningStack } from "../../middlewares/provisioning-stack";
import { AuthHeroConfig, Bindings, Variables } from "../../types";
import { SyncRunResult, runConnectionSync } from "./engine";
import { SyncBudget } from "./run";
import { withRunScopedReads } from "./run-data";

export const DEFAULT_BUDGET_MS = 25_000;
/**
 * Creating a user takes about 8 queries with the delivery of its outbox
 * event; blocking one also revokes its sessions, and group writes cost more.
 */
export const DEFAULT_MAX_WRITES = 40;
const MAX_CONNECTIONS = 50;

type ExecutionContext = Parameters<Hono["request"]>[3];

export interface RunDirectorySyncOptions {
  /** The same config that is passed to `init()`. */
  config: AuthHeroConfig;
  /** The same environment that is passed to the app, `ISSUER` at least. */
  env: Pick<Bindings, "ISSUER"> & Partial<Bindings>;
  /** The Worker's execution context, for hooks that run after the sync. */
  executionCtx?: ExecutionContext;
  /** Only this tenant's connections. */
  tenantId?: string;
  /**
   * No new work is started after this time, except for the first user or
   * group of a run. Default 25 seconds.
   */
  budgetMs?: number;
  /**
   * Users, groups and batches of memberships to write at most. Every try that
   * fails for a user counts as well. The default, 40, keeps a run within D1's limit of 1000 queries per Worker invocation.
   * Hosts without such a limit can raise it to finish large directories in
   * fewer runs.
   */
  maxWrites?: number;
}

export interface RunDirectorySyncResult {
  /** The connections that were worked on. */
  connections: {
    tenant_id: string;
    connection_id: string;
    /** `error`: something in AuthHero failed. It is tried again later. */
    result: SyncRunResult | "error";
  }[];
  /** There is more to do: call again, now or with the next cron event. */
  pending: boolean;
}

/**
 * Work on the directory syncs that are due. AuthHero has no scheduler of its
 * own, so the host calls this every 5 minutes or so. A large directory is
 * synced over several calls. Calling it twice at the same time is safe.
 */
export async function runDirectorySync(
  options: RunDirectorySyncOptions,
): Promise<RunDirectorySyncResult> {
  const { config, tenantId: tenant_id } = options;
  const provisionings = config.dataAdapter.directoryProvisionings;
  if (!provisionings) return { connections: [], pending: false };

  const budget: SyncBudget = {
    deadline: Date.now() + (options.budgetMs ?? DEFAULT_BUDGET_MS),
    writes: options.maxWrites ?? DEFAULT_MAX_WRITES,
  };
  const due = await provisionings.listDue({
    now: new Date().toISOString(),
    limit: MAX_CONNECTIONS,
    tenant_id,
  });

  const connections: RunDirectorySyncResult["connections"] = [];
  for (const connection of due) {
    if (budget.writes <= 0 || Date.now() >= budget.deadline) break;
    connections.push({
      ...connection,
      // One broken connection must not keep the others from being synced.
      result: await runOneSync({ ...options, ...connection, budget }).catch(
        (err: unknown) => {
          console.error(
            `Directory sync of connection ${connection.connection_id} failed:`,
            err,
          );
          return "error" as const;
        },
      ),
    });
  }
  return {
    connections,
    pending:
      connections.length < due.length ||
      due.length === MAX_CONNECTIONS ||
      connections.some(({ result }) => result === "paused"),
  };
}

/**
 * Run the sync of one connection in a request of its own. User writes need
 * the hooks, the outbox and the logs of a request context, and the app that
 * provides them is not reachable from outside.
 */
export async function runOneSync(params: {
  config: AuthHeroConfig;
  env: Pick<Bindings, "ISSUER"> & Partial<Bindings>;
  executionCtx?: ExecutionContext;
  tenant_id: string;
  connection_id: string;
  budget: SyncBudget;
}): Promise<SyncRunResult> {
  const { config, env, tenant_id, connection_id, budget } = params;
  let result: SyncRunResult = "idle";
  let failure: unknown;

  const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  useProvisioningStack(app, {
    ...config,
    dataAdapter: withRunScopedReads(config.dataAdapter),
  });
  app.post("*", async (ctx) => {
    ctx.set("tenant_id", tenant_id);
    result = await runConnectionSync(ctx, { tenant_id, connection_id, budget });
    return ctx.body(null, 204);
  });
  app.onError((err, ctx) => {
    failure = err;
    return ctx.body(null, 500);
  });

  await app.request(
    new URL("directory-sync", env.ISSUER).href,
    { method: "POST", headers: { "user-agent": "authhero-directory-sync" } },
    // The stack sets `data` from the config.
    { ...env, data: undefined },
    params.executionCtx,
  );
  if (failure !== undefined) throw failure;
  return result;
}
