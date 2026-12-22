import { defineConfig } from 'vitest/config';

/** Read-only mainnet checks over gRPC (network required). */
export default defineConfig({
  test: {
    include: ['test/mainnet/**/*.test.ts'],
    environment: 'node',
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
