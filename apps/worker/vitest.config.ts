import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['test/global-setup.ts'],
    // One wrangler + one D1 serves every file — running files in parallel
    // causes cross-talk DO/D1 internal errors in workerd.
    fileParallelism: false,
    testTimeout: 90_000,
    hookTimeout: 90_000,
  },
});
