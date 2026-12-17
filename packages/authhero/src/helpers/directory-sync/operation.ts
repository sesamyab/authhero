import {
  TenantOperation,
  TenantOperationKind,
  TenantOperationsAdapter,
} from "@authhero/adapter-interfaces";
import { AuthHeroConfig, Bindings } from "../../types";
import {
  DEFAULT_BUDGET_MS,
  DEFAULT_MAX_WRITES,
  runOneSync,
} from "./run-directory-sync";

type ExecutionContext = Parameters<typeof runOneSync>[0]["executionCtx"];

/**
 * The tenant operation that runs a requested sync to the end. "Synchronize
 * now" enqueues it when the configured executor lists this kind; without one
 * the request does one slice and the scheduled job the rest.
 */
export const DIRECTORY_SYNC_OPERATION_KIND =
  "directory-sync" satisfies TenantOperationKind;

/** The operation's `input`. */
export interface DirectorySyncOperationInput {
  connection_id: string;
  /** The requested sync. The operation ends when it is no longer pending. */
  synchronization_id: string;
}

/**
 * What the operation needs from a durable engine. Cloudflare Workflows'
 * `WorkflowStep` has this shape: every `do` is a step whose result is saved,
 * so a restarted instance continues after the last slice it finished.
 */
export interface DirectorySyncStepRunner {
  do<T>(name: string, fn: () => Promise<T>): Promise<T>;
  /** Without it, a sync that another run holds is left to that run. */
  sleep?(name: string, duration: number): Promise<void>;
}

export interface RunDirectorySyncOperationParams {
  /** The same config that is passed to `init()`. */
  config: AuthHeroConfig;
  /** The same environment that is passed to the app, `ISSUER` at least. */
  env: Pick<Bindings, "ISSUER"> & Partial<Bindings>;
  /**
   * For the outbox deliveries and hooks that run after each slice. Pass the
   * Workflow's own `ctx`.
   */
  executionCtx?: ExecutionContext;
  operation_id: string;
  step: DirectorySyncStepRunner;
  /**
   * Where the operation row is: the control plane's store, the one the host
   * enqueues it with and `reconcileTenantOperations` reads. Defaults to
   * `config.dataAdapter.tenantOperations`, which is that store only for
   * tenants that share the control plane's database. A tenant with its own
   * database (Workers for Platforms) gets its adapter as `config.dataAdapter`
   * and the control plane's store here.
   */
  stores?: { tenantOperations: TenantOperationsAdapter };
  /** The time of one slice. Default 25 seconds. */
  budgetMs?: number;
  /**
   * The writes of one slice. Default 40, within D1's limit of 1000 queries
   * per Worker invocation.
   */
  maxWrites?: number;
  /** Slices at most, before the sync is left to the scheduled job. */
  maxSlices?: number;
}

const DEFAULT_MAX_SLICES = 500;
/** How long to wait for another run that holds the sync, or a directory that didn't answer. */
const BACKOFF_MS = 60 * 1000;

interface SliceResult {
  /** The requested sync is no longer pending. */
  done: boolean;
  /** The slice got nowhere for a reason that takes time to pass. */
  wait: boolean;
}

function parseInput(
  operation: TenantOperation,
): DirectorySyncOperationInput | null {
  const input = operation.input;
  const connection_id = input?.connection_id;
  const synchronization_id = input?.synchronization_id;
  if (
    typeof connection_id !== "string" ||
    typeof synchronization_id !== "string"
  ) {
    return null;
  }
  return { connection_id, synchronization_id };
}

/**
 * Run a requested directory sync until it is finished, one slice per step.
 * The sync keeps its own lease and progress in its provisioning, as with the
 * scheduled job: the steps only call the same `runOneSync` until the sync is
 * no longer pending, so an overlapping scheduled run is safe, and whatever
 * this operation leaves the scheduled job finishes.
 *
 * The operation succeeds when the sync is finished, whatever its outcome,
 * which is reported in `result` (and in the provisioning and the logs, as for
 * every sync).
 */
export async function runDirectorySyncOperation(
  params: RunDirectorySyncOperationParams,
): Promise<TenantOperation | null> {
  const { config, step, operation_id } = params;
  const operations =
    params.stores?.tenantOperations ?? config.dataAdapter.tenantOperations;
  const provisionings = config.dataAdapter.directoryProvisionings;
  if (!operations) {
    throw new Error(
      "The directory-sync operation needs the tenantOperations adapter",
    );
  }

  const fail = (error: string) =>
    step.do("mark failed", async () => {
      await operations.update(operation_id, {
        status: "failed",
        error,
        finished_at: new Date().toISOString(),
      });
      return null;
    });

  const start = await step.do("start", async () => {
    const operation = await operations.get(operation_id);
    // Thrown, so that the instance errors and is reconciled as failed: a run
    // that reads another store than the one with the row must not end as if
    // it had synced.
    if (!operation) {
      throw new Error(`Tenant operation ${operation_id} not found`);
    }
    const input = parseInput(operation);
    if (operation.tenant_id && input && operation.status === "pending") {
      await operations.update(operation_id, {
        status: "running",
        current_step: "synchronizing",
      });
    }
    return { tenant_id: operation.tenant_id, input, status: operation.status };
  });
  if (start.status !== "pending" && start.status !== "running") {
    return operations.get(operation_id);
  }
  const { tenant_id, input } = start;
  if (!tenant_id || !input) {
    await fail(
      "The operation needs a tenant_id and an input with connection_id and synchronization_id",
    );
    return operations.get(operation_id);
  }
  if (!provisionings) {
    await fail("The database adapter does not support directory sync");
    return operations.get(operation_id);
  }

  const isPending = async () =>
    (await provisionings.get(tenant_id, input.connection_id))
      ?.synchronization_id === input.synchronization_id;

  const maxSlices = params.maxSlices ?? DEFAULT_MAX_SLICES;
  let done = false;
  try {
    for (let slice = 1; slice <= maxSlices && !done; slice++) {
      const result = await step.do(
        `slice ${slice}`,
        async (): Promise<SliceResult> => {
          if (!(await isPending())) return { done: true, wait: false };
          const budget = {
            deadline: Date.now() + (params.budgetMs ?? DEFAULT_BUDGET_MS),
            writes: params.maxWrites ?? DEFAULT_MAX_WRITES,
          };
          const outcome = await runOneSync({
            config,
            env: params.env,
            executionCtx: params.executionCtx,
            tenant_id,
            connection_id: input.connection_id,
            budget,
          });
          const usedBudget =
            budget.writes <= 0 || Date.now() >= budget.deadline;
          return {
            done: !(await isPending()),
            // `idle`: another run holds the sync. `paused` with budget left:
            // the directory didn't answer, and the sync waits for it.
            wait: outcome === "idle" || (outcome === "paused" && !usedBudget),
          };
        },
      );
      done = result.done;
      if (!done && result.wait) {
        if (!step.sleep) break;
        await step.sleep(`wait ${slice}`, BACKOFF_MS);
      }
    }
  } catch (err) {
    await fail(err instanceof Error ? err.message : String(err));
    throw err;
  }

  await step.do("finish", async () => {
    const provisioning = await provisionings.get(
      tenant_id,
      input.connection_id,
    );
    const finished =
      provisioning?.synchronization_id !== input.synchronization_id;
    await operations.update(operation_id, {
      ...(finished
        ? { status: "succeeded", current_step: "finished" }
        : {
            status: "failed",
            error:
              "The synchronization was left to the scheduled job (runDirectorySync) before it finished",
          }),
      result: {
        connection_id: input.connection_id,
        synchronization_id: input.synchronization_id,
        ...(finished && provisioning?.last_synchronization_status
          ? { synchronization_status: provisioning.last_synchronization_status }
          : {}),
        ...(finished && provisioning?.last_synchronization_error
          ? { synchronization_error: provisioning.last_synchronization_error }
          : {}),
      },
      finished_at: new Date().toISOString(),
    });
    return null;
  });
  return operations.get(operation_id);
}
