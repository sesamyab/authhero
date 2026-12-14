/**
 * The `updated_at` of a write that replaces `previous`: now, but always after
 * `previous`. Two writes then never leave the same value, also within one
 * millisecond, so a reader can use `updated_at` as the row's revision.
 */
export function nextRevision(
  previous: string | null | undefined,
  now: number = Date.now(),
): string {
  const after = previous ? Date.parse(previous) + 1 : Number.NaN;
  return new Date(
    Number.isNaN(after) ? now : Math.max(now, after),
  ).toISOString();
}

/** How often a write retries when other writes keep changing the row. */
const REVISION_WRITE_ATTEMPTS = 5;

/**
 * Write a row so that its `updated_at` changes with every write.
 *
 * `write(previous, next)` applies the change and sets `updated_at` to `next`
 * only while the stored `updated_at` is still `previous` (null: not set), and
 * resolves whether it did. With a `condition`, that is the revision the caller
 * read: the write happens only while the row is unchanged since. Without one,
 * the stored revision is read and the write is retried when another write
 * lands in between.
 *
 * Resolves false when the condition no longer holds or there is no such row.
 */
export async function writeWithNextRevision(params: {
  condition?: { updated_at: string };
  /** The stored row's `updated_at`; undefined when there is no row. */
  read: () => Promise<{ updated_at: string | null } | undefined>;
  write: (previous: string | null, next: string) => Promise<boolean>;
}): Promise<boolean> {
  const { condition, read, write } = params;
  if (condition) {
    return write(condition.updated_at, nextRevision(condition.updated_at));
  }
  for (let attempt = 0; attempt < REVISION_WRITE_ATTEMPTS; attempt++) {
    const row = await read();
    if (!row) return false;
    if (await write(row.updated_at, nextRevision(row.updated_at))) {
      return true;
    }
  }
  throw new Error(
    "The row was changed by other writes on every attempt. Try again.",
  );
}
