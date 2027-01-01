const MAX_ATTEMPTS = 8;
const FIRST_DELAY_MS = 10;
const MAX_DELAY_MS = 200;
// A lock wait timeout can take most of a minute by itself (50 s by default), so
// a slow failure is passed on instead of multiplied.
const NO_RETRY_AFTER_MS = 5_000;

const DEADLOCK = 1213;
const LOCK_WAIT_TIMEOUT = 1205;

/**
 * Whether MySQL gave up on a statement because of other transactions' locks: a
 * deadlock or a lock wait timeout. mysql2 sets `errno`. The PlanetScale driver
 * has Vitess's text, which ends the MySQL error with `(errno 1213)`.
 */
export function isLockConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ("errno" in error && typeof error.errno === "number") {
    return error.errno === DEADLOCK || error.errno === LOCK_WAIT_TIMEOUT;
  }
  return (
    "message" in error &&
    typeof error.message === "string" &&
    /\(errno (1213|1205)\)/.test(error.message)
  );
}

/**
 * Run `work` again when it lost a lock conflict, a bounded number of times and
 * with a random delay. InnoDB may pick any of several competing transactions as
 * the victim of a deadlock, so a correct locking order does not replace this.
 *
 * `work` must be a whole transaction, or a single statement outside of one. A
 * deadlock rolls back the whole transaction, so repeating only a part of it
 * would lose the locks and the writes before that part. Both errors mean that
 * nothing of `work` was stored. Others, such as a lost connection, don't, and
 * are passed on.
 */
export async function retryLockConflicts<T>(
  work: () => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      const limit = Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** attempt);
      const delay = Math.random() * limit;
      if (
        attempt >= MAX_ATTEMPTS ||
        !isLockConflict(error) ||
        Date.now() - startedAt + delay > NO_RETRY_AFTER_MS
      ) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}
