import { describe, expect, it, vi } from "vitest";
import {
  WorkerLoaderCodeExecutor,
  type WorkerCode,
  type WorkerLoader,
  type WorkerLoaderLimits,
} from "../src/code-executor/worker-loader";

const OK = { success: true, durationMs: 1, apiCalls: [] };

/** A loader that records what it is given and answers with `respond`. */
function fakeLoader(respond: () => Response | Promise<Response>) {
  const limits: Array<WorkerLoaderLimits | undefined> = [];
  const code: WorkerCode[] = [];
  const stub = {
    getEntrypoint: (
      _name?: string,
      options?: { limits?: WorkerLoaderLimits },
    ) => {
      limits.push(options?.limits);
      return { fetch: async () => respond() };
    },
  };
  const loader: WorkerLoader = {
    load: (worker) => {
      code.push(worker);
      return stub;
    },
    get: (_id, callback) => {
      void callback().then((worker) => code.push(worker));
      return stub;
    },
  };
  return { loader, limits, code };
}

const PARAMS = {
  code: "exports.onExecutePostLogin = async () => {};",
  hookCodeId: "act_1",
  triggerId: "post-user-login",
  event: {},
};

describe("WorkerLoaderCodeExecutor limits", () => {
  it("limits CPU time and subrequests by default", async () => {
    const { loader, limits, code } = fakeLoader(() => Response.json(OK));
    const executor = new WorkerLoaderCodeExecutor({ loader });

    expect(await executor.execute({ ...PARAMS, timeoutMs: 5000 })).toEqual(OK);
    await executor.execute(PARAMS);
    await executor.execute({ ...PARAMS, hookCodeId: undefined });

    const defaults = { cpuMs: 5000, subRequests: 1000 };
    expect(limits).toEqual([defaults, defaults, defaults]);
    // The loader wants the same content for the same id, whatever the limits.
    for (const worker of code) expect(worker).not.toHaveProperty("limits");
  });

  it("takes limits from the options and the call, never above the timeout", async () => {
    const { loader, limits } = fakeLoader(() => Response.json(OK));
    const executor = new WorkerLoaderCodeExecutor({
      loader,
      limits: { cpuMs: 200, subRequests: 10 },
    });

    await executor.execute({ ...PARAMS, timeoutMs: 5000 });
    await executor.execute({ ...PARAMS, timeoutMs: 5000, cpuLimitMs: 700 });
    await executor.execute({ ...PARAMS, timeoutMs: 100, cpuLimitMs: 700 });

    expect(limits).toEqual([
      { cpuMs: 200, subRequests: 10 },
      { cpuMs: 700, subRequests: 10 },
      { cpuMs: 100, subRequests: 10 },
    ]);
  });

  it("fails when the runtime stops the run with an exception", async () => {
    const { loader } = fakeLoader(() => {
      throw new Error("Worker exceeded CPU time limit.");
    });
    const result = await new WorkerLoaderCodeExecutor({ loader }).execute({
      ...PARAMS,
      timeoutMs: 5000,
    });
    expect(result).toMatchObject({
      success: false,
      error: "Worker exceeded CPU time limit.",
      apiCalls: [],
    });
  });

  it("fails on an error response, whatever its body says", async () => {
    const { loader } = fakeLoader(() => Response.json(OK, { status: 503 }));
    const result = await new WorkerLoaderCodeExecutor({ loader }).execute(
      PARAMS,
    );
    expect(result).toMatchObject({ success: false, apiCalls: [] });
    expect(result.error).toContain("503");
  });

  it("gives up on a run that waits past the timeout", async () => {
    const { loader } = fakeLoader(() => new Promise<Response>(() => {}));
    const result = await new WorkerLoaderCodeExecutor({ loader }).execute({
      ...PARAMS,
      timeoutMs: 20,
    });
    expect(result).toMatchObject({
      success: false,
      timedOut: true,
      apiCalls: [],
    });
    expect(result.error).toContain("timed out after 20ms");
  });

  it("fails a loop that blocked the host too, and drops its API calls", async () => {
    const { loader } = fakeLoader(() => {
      const end = Date.now() + 60;
      while (Date.now() < end);
      return Response.json({
        ...OK,
        apiCalls: [{ method: "accessToken.setCustomClaim", args: ["a", 1] }],
        logs: [{ level: "log", message: "done" }],
      });
    });
    const result = await new WorkerLoaderCodeExecutor({ loader }).execute({
      ...PARAMS,
      timeoutMs: 20,
    });
    expect(result).toMatchObject({
      success: false,
      apiCalls: [],
      logs: [{ level: "log", message: "done" }],
    });
    expect(result.error).toContain("timed out");
  });

  it("lets a slow network call finish within the timeout, and leaves no timer", async () => {
    const clear = vi.spyOn(globalThis, "clearTimeout");
    const { loader } = fakeLoader(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return Response.json(OK);
    });
    const result = await new WorkerLoaderCodeExecutor({ loader }).execute({
      ...PARAMS,
      timeoutMs: 2000,
    });
    expect(result).toEqual(OK);
    expect(clear).toHaveBeenCalled();
    clear.mockRestore();
  });
});
