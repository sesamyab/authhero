---
"@authhero/cloudflare-adapter": minor
"@authhero/adapter-interfaces": minor
"authhero": patch
---

An action that keeps the CPU busy no longer outlives its timeout and then counts as a success.

- `WorkerLoaderCodeExecutor` passes Cloudflare's limits for dynamic workers on every run: 5000 ms of CPU time and 1000 subrequests. Change them with the new `limits` option. Waiting for the network is not CPU time, so actions with slow network calls keep working. A run that reaches a limit fails.
- The executor now applies `timeoutMs` itself, which also covers the action test endpoint.
- A run that ends after the timeout is recorded as `action_timeout` and its API calls are dropped, whichever executor ran it. Blocking and `fail_closed` hooks refuse the request.

- `CodeExecutionResult` has an optional `timedOut`, which an executor sets when it gave up because of `timeoutMs`. The run is then always recorded as `action_timeout`.

Local `workerd` accepts the limits but does not enforce them.
