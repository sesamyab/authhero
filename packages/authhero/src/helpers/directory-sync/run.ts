import {
  DataAdapters,
  DirectoryProvisioning,
} from "@authhero/adapter-interfaces";
import { ProvisioningContext, ProvisioningCtx } from "../provisioning/context";
import { DirectorySource } from "./source";
import { SyncState } from "./state";

/** How long a sync that has stopped reporting progress blocks others. */
export const LEASE_MS = 3 * 60 * 1000;
const HEARTBEAT_MS = 30 * 1000;
/**
 * The work a run that is killed loses at most. Saving is one query, so it is
 * not done for every user.
 */
const SAVE_PROGRESS_MS = 5 * 1000;
const SAVE_PROGRESS_WRITES = 20;

/** Another process has taken over, or the configuration was deleted. */
export class LeaseLostError extends Error {}

/** How much one run may do before it saves its position and returns. */
export interface SyncBudget {
  /** Epoch ms. */
  deadline: number;
  writes: number;
}

/** One run of a sync: what the steps need, and how they save progress. */
export class SyncRun {
  /** When the lease was last confirmed. */
  private savedAt: number;
  /** When the last save began, and the writes that were left then. */
  private lastSave: { at: number; writes: number };
  /** Something was finished in this run. */
  private progressed = false;
  readonly ctx: ProvisioningCtx;
  readonly s: ProvisioningContext;
  readonly provisionings: NonNullable<DataAdapters["directoryProvisionings"]>;
  readonly provisioning: DirectoryProvisioning;
  readonly source: DirectorySource;
  readonly synchronization_id: string;
  readonly state: SyncState;
  private readonly token: string;
  private readonly budget: SyncBudget;

  constructor(params: {
    ctx: ProvisioningCtx;
    s: ProvisioningContext;
    provisionings: NonNullable<DataAdapters["directoryProvisionings"]>;
    provisioning: DirectoryProvisioning;
    source: DirectorySource;
    synchronization_id: string;
    state: SyncState;
    token: string;
    budget: SyncBudget;
    /** When the lease was claimed (epoch ms). */
    claimedAt: number;
  }) {
    this.savedAt = params.claimedAt;
    this.ctx = params.ctx;
    this.s = params.s;
    this.provisionings = params.provisionings;
    this.provisioning = params.provisioning;
    this.source = params.source;
    this.synchronization_id = params.synchronization_id;
    this.state = params.state;
    this.token = params.token;
    this.budget = params.budget;
    this.lastSave = { at: params.claimedAt, writes: params.budget.writes };
  }

  /** For writes that must only apply while this run holds the lease. */
  get lease(): { connection_id: string; token: string } {
    return { connection_id: this.s.connection_id, token: this.token };
  }

  /** Nothing new should be started. */
  get exhausted(): boolean {
    return this.budget.writes <= 0 || Date.now() >= this.budget.deadline;
  }

  /**
   * The run ends here. Reading can take the whole budget, and a run that
   * finished nothing would be repeated forever, so the first user or group is
   * always worked on.
   */
  get stopping(): boolean {
    return this.progressed && this.exhausted;
  }

  /** Writes the budget has left. */
  get writesLeft(): number {
    return this.budget.writes;
  }

  /** Also for a write that failed, which costs as many queries. */
  wrote(): void {
    this.budget.writes--;
  }

  /** Save the position and extend the lease. */
  async save(params: { release?: boolean } = {}): Promise<void> {
    const now = Date.now();
    this.lastSave = { at: now, writes: this.budget.writes };
    const saved = await this.provisionings.checkpoint(
      this.s.tenant_id,
      this.s.connection_id,
      this.token,
      {
        synchronization_id: this.synchronization_id,
        state: this.state,
        expires_at: new Date(
          params.release ? now : now + LEASE_MS,
        ).toISOString(),
      },
    );
    if (!saved) throw new LeaseLostError();
    this.savedAt = now;
  }

  /**
   * Keep the lease during a long step. Called before every write too: the
   * write then starts with the lease confirmed and at least
   * `LEASE_MS - HEARTBEAT_MS` left, so a run that has lost it (a slow answer
   * from the directory) stops with {@link LeaseLostError} instead.
   */
  async heartbeat(): Promise<void> {
    if (Date.now() - this.savedAt > HEARTBEAT_MS) await this.save();
  }

  /**
   * A user or group is finished and recorded in the state. Saved now and
   * then, so that a run that is killed doesn't lose all of it.
   */
  async progress(): Promise<void> {
    this.progressed = true;
    if (
      Date.now() - this.lastSave.at > SAVE_PROGRESS_MS ||
      this.lastSave.writes - this.budget.writes >= SAVE_PROGRESS_WRITES
    ) {
      await this.save();
    }
  }
}
