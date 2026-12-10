import { defineConfig } from "vitest/config";

// Benchmarks only run on request (`pnpm bench:groups`), never with `vitest run`.
export default defineConfig({
  test: {
    include: ["bench/**/*.bench.ts"],
    testTimeout: 30 * 60 * 1000,
  },
});
