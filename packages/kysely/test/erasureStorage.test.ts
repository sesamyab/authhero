import { describe, expect, it } from "vitest";
import { defineErasureStorageConformance } from "../../adapter-interfaces/test-utils/erasure-storage-conformance";
import { createErasureStorage } from "../src";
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
