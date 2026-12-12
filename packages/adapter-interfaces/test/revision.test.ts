import { describe, expect, it } from "vitest";
import { nextRevision, writeWithNextRevision } from "../src/utils/revision";

const T = "2026-12-12T10:00:00.000Z";

describe("nextRevision", () => {
  it("is now when that is later", () => {
    expect(nextRevision(T, Date.parse(T) + 50)).toBe(
      "2026-12-12T10:00:00.050Z",
    );
  });

  it("is after the previous one within the same millisecond", () => {
    expect(nextRevision(T, Date.parse(T))).toBe("2026-12-12T10:00:00.001Z");
  });

  it("is after the previous one when the clock is behind", () => {
    expect(nextRevision(T, Date.parse(T) - 1000)).toBe(
      "2026-12-12T10:00:00.001Z",
    );
  });

  it("is now without a usable previous one", () => {
    const now = Date.parse(T);
    expect(nextRevision(null, now)).toBe(T);
    expect(nextRevision("", now)).toBe(T);
    expect(nextRevision("not a date", now)).toBe(T);
  });
});

describe("writeWithNextRevision", () => {
  it("writes against the condition only", async () => {
    const writes: [string | null, string][] = [];
    const result = await writeWithNextRevision({
      condition: { updated_at: T },
      read: async () => {
        throw new Error("not read");
      },
      write: async (previous, next) => {
        writes.push([previous, next]);
        return false;
      },
    });
    expect(result).toBe(false);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.[0]).toBe(T);
    expect(writes[0]?.[1] > T).toBe(true);
  });

  it("retries when another write lands in between", async () => {
    const stored = [T, "2026-12-12T10:00:00.001Z"];
    const previousOnes: (string | null)[] = [];
    const result = await writeWithNextRevision({
      read: async () => ({ updated_at: stored.shift() ?? null }),
      write: async (previous) => {
        previousOnes.push(previous);
        return previousOnes.length === 2;
      },
    });
    expect(result).toBe(true);
    expect(previousOnes).toEqual([T, "2026-12-12T10:00:00.001Z"]);
  });

  it("answers false when there is no row", async () => {
    expect(
      await writeWithNextRevision({
        read: async () => undefined,
        write: async () => true,
      }),
    ).toBe(false);
  });
});
