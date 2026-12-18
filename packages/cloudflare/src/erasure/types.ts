// Structural types for the bindings, so nothing here imports
// `cloudflare:workers`. The real `DurableObjectStorage` and `R2Bucket` satisfy
// them.

type SqlValue = ArrayBuffer | string | number | null;

/** `ctx.storage` of a SQLite-backed Durable Object. */
export interface BlockStorage {
  sql: {
    exec(
      query: string,
      ...bindings: (string | number | null)[]
    ): { toArray(): Record<string, SqlValue>[] };
  };
  transactionSync<T>(closure: () => T): T;
  /** Resolves once every earlier write is on disk. */
  sync(): Promise<void>;
  setAlarm(scheduledTime: number): Promise<void>;
  /** Null if none is set, also while one is handled and no new one was set. */
  getAlarm(): Promise<number | null>;
}

/**
 * The R2 bucket of the journal. There is deliberately no `delete`: an entry is
 * never changed or removed here. Back that with a bucket lock.
 */
export interface JournalBucket {
  put(
    key: string,
    value: Uint8Array,
    options: {
      onlyIf: Headers;
      sha256: ArrayBuffer;
      httpMetadata: { contentType: string };
    },
  ): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  list(options: {
    prefix: string;
    startAfter?: string;
    limit: number;
  }): Promise<{ objects: { key: string }[] }>;
}
