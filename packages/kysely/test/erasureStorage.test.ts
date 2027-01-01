import type { Kysely } from "kysely";
import { describe, expect, it } from "vitest";
import { defineErasureStorageConformance } from "../../adapter-interfaces/test-utils/erasure-storage-conformance";
import { createErasureStorage, type Database } from "../src";
import { getTestServer } from "./helpers/test-server";
import { erasureTables } from "./helpers/erasure-tables";

defineErasureStorageConformance({
  describe,
  it,
  expect,
  name: "kysely",
  setup: async () => {
    const { db } = await getTestServer();
    return { storage: createErasureStorage(db), tables: erasureTables(db) };
  },
});

/** A storage that lets `compete` finish right after its first statement. */
function interruptedStorage(
  db: Kysely<Database>,
  compete: () => Promise<unknown>,
) {
  let done = false;
  return createErasureStorage(
    db.withPlugin({
      transformQuery: ({ node }) => node,
      transformResult: async ({ result }) => {
        if (!done) {
          done = true;
          await compete();
        }
        return result;
      },
    }),
  );
}

// Each of these is one upsert and then a read, so a competing call can only come
// between the two. Whatever was stored first has to stay.
describe("erasure storage when a competing call comes in between", () => {
  it.each([
    { wanted: 5, competing: 3 },
    { wanted: 3, competing: 5 },
  ])(
    "keeps the higher generation: $wanted against $competing",
    async ({ wanted, competing }) => {
      const { db } = await getTestServer();
      const other = createErasureStorage(db);
      const storage = interruptedStorage(db, () =>
        other.tenantGenerations.install("t1", competing),
      );
      expect(
        await storage.tenantGenerations.install("t1", wanted),
      ).toMatchObject({ traffic_generation: 5 });
      expect(await other.tenantGenerations.get("t1")).toMatchObject({
        traffic_generation: 5,
      });
    },
  );

  it("keeps the receipt of a step that is scheduled meanwhile", async () => {
    const { db } = await getTestServer();
    const other = createErasureStorage(db);
    const at = "2026-01-01T00:00:00.000Z";
    const done_at = "2026-01-02T00:00:00.000Z";
    const storage = interruptedStorage(db, () =>
      other.steps.schedule("t1", "op_1", ["keys"], at),
    );
    expect(
      await storage.steps.complete("t1", "op_1", "keys", done_at),
    ).toMatchObject({ done_at });
    const [stored] = await other.steps.list("t1", "op_1");
    expect(stored).toMatchObject({ done_at });
    expect(stored).not.toHaveProperty("next_attempt_at");
  });

  it("keeps the first receipt of a step", async () => {
    const { db } = await getTestServer();
    const other = createErasureStorage(db);
    const first = "2026-01-02T00:00:00.000Z";
    const late = "2026-01-01T00:00:00.000Z";
    let competing: unknown;
    const storage = interruptedStorage(db, async () => {
      competing = await other.steps.complete("t1", "op_1", "keys", late);
    });
    const receipt = await storage.steps.complete("t1", "op_1", "keys", first);
    expect(receipt).toMatchObject({ done_at: first });
    expect(competing).toEqual(receipt);
    expect(await other.steps.list("t1", "op_1")).toEqual([receipt]);
  });
});
