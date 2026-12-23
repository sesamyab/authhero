export interface CodeExecutionLog {
  level: "log" | "info" | "warn" | "error" | "debug";
  message: string;
}

export interface CodeExecutionResult {
  success: boolean;
  error?: string;
  /**
   * Set by an executor that stopped waiting for the run because of
   * `timeoutMs`, so the host does not have to guess it from the clock.
   */
  timedOut?: boolean;
  durationMs: number;
  apiCalls: Array<{ method: string; args: unknown[] }>;
  /**
   * Console output captured from the user code during execution. Populated by
   * executors that shadow `console.*` inside the sandbox; absent on executors
   * that don't support capture.
   */
  logs?: CodeExecutionLog[];
}

export interface CodeExecutor {
  execute(params: {
    code: string;
    hookCodeId?: string;
    triggerId: string;
    event: Record<string, unknown>;
    /** Wall-clock timeout for the entire execution (ms). */
    timeoutMs?: number;
    /**
     * CPU-time limit (ms) for runtimes that distinguish CPU time from
     * wall-clock time (e.g. Cloudflare Workers for Platforms).
     * Ignored by executors that do not support CPU-time limits.
     */
    cpuLimitMs?: number;
  }): Promise<CodeExecutionResult>;

  /**
   * Deploy user code to the execution environment.
   * Called when hook code is created or updated.
   * Optional — LocalCodeExecutor does not need this.
   */
  deploy?(hookCodeId: string, code: string): Promise<void>;

  /**
   * Remove user code from the execution environment.
   * Called when hook code is deleted.
   * Optional — LocalCodeExecutor does not need this.
   */
  remove?(hookCodeId: string): Promise<void>;
}
