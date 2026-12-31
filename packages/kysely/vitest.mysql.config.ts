import { defineConfig } from "vitest/config";

// Tests that need a real MySQL 8.4, for `pnpm kysely test:mysql`. Their names
// don't match the default pattern, so the normal test run doesn't include them.
export default defineConfig({
  test: {
    include: ["test/mysql/**/*.mysql.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
