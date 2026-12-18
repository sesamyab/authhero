import Database from "better-sqlite3";
import type { BlockStorage, JournalBucket } from "../../src/erasure";

/** Thrown where a test lets the process end. */
export class Crash extends Error {}

/**
 * Durable Object storage on an in-memory SQLite database. Hand the same
 * instance to a new service to act out a restart: the storage survives, what
 * the service held in memory does not.
 */
export class FakeStorage implements BlockStorage {
  alarmAt: number | null = null;
  /** Called before each durable step. Throw to act out a crash there. */
  before: (step: string) => void = () => {};
  readonly db = new Database(":memory:");

  readonly sql: BlockStorage["sql"] = {
    exec: (query, ...bindings) => {
      const statement = this.db.prepare<(string | number | null)[], any>(query);
      if (statement.reader) {
        const rows = statement.all(...bindings);
        return { toArray: () => rows };
      }
      this.before(query.trim().split(/\s+/).slice(0, 3).join(" "));
      statement.run(...bindings);
      return { toArray: () => [] };
    },
  };

  transactionSync<T>(closure: () => T): T {
    return this.db.transaction(closure)();
  }

  async sync(): Promise<void> {
    this.before("sync");
  }

  async setAlarm(time: number): Promise<void> {
    this.before("setAlarm");
    this.alarmAt = time;
  }

  async getAlarm(): Promise<number | null> {
    return this.alarmAt;
  }
}

/** R2 with strong consistency and `If-None-Match: *`. */
export class FakeBucket implements JournalBucket {
  readonly objects = new Map<string, Uint8Array>();
  puts = 0;
  /**
   * What happens to the next calls. `lost`: carried out, but the answer is
   * lost. `late`: fails, and is carried out when `land` is called.
   */
  nextPut: ("fail" | "lost" | "ignore" | "late")[] = [];
  land: () => void = () => {};
  failGets = 0;
  /** Awaited before a read is answered. */
  beforeGet: () => void | Promise<void> = () => {};
  /** A bucket lock: a write to a taken key is an error, before any condition. */
  locked = false;

  async put(
    ...[key, value, options]: Parameters<JournalBucket["put"]>
  ): Promise<unknown> {
    this.puts++;
    const fault = this.nextPut.shift();
    // Let concurrent callers run, as a real call would.
    await Promise.resolve();
    if (fault === "fail") throw new Crash("put failed");
    if (fault === "ignore") return null;
    if (fault === "late") {
      // The condition is evaluated when the write commits.
      this.land = () => void this.insert(key, value);
      throw new Crash("timeout");
    }
    if (options.onlyIf.get("If-None-Match") !== "*") {
      throw new Error("An unconditional write to the journal");
    }
    if (this.locked && this.objects.has(key)) {
      throw new Error("ObjectLockedByBucketPolicy");
    }
    const inserted = this.insert(key, value);
    if (fault === "lost") throw new Crash("answer lost");
    return inserted ? {} : null;
  }

  private insert(key: string, value: Uint8Array): boolean {
    if (this.objects.has(key)) return false;
    this.objects.set(key, value.slice());
    return true;
  }

  async get(key: string) {
    await this.beforeGet();
    if (this.failGets > 0) {
      this.failGets--;
      throw new Crash("get failed");
    }
    const value = this.objects.get(key);
    return value ? { arrayBuffer: async () => value.slice().buffer } : null;
  }

  async list(options: Parameters<JournalBucket["list"]>[0]) {
    const { prefix, startAfter = "", limit } = options;
    const keys = [...this.objects.keys()]
      .filter((key) => key.startsWith(prefix) && key > startAfter)
      .sort();
    return { objects: keys.slice(0, limit).map((key) => ({ key })) };
  }

  text(key: string): string {
    return new TextDecoder().decode(this.objects.get(key));
  }

  set(key: string, body: string): void {
    this.objects.set(key, new TextEncoder().encode(body));
  }
}
