import { defineConfig } from 'vitest/config';
import path from 'node:path';

/** Runs only the Package A QA file (scripts/qa-wave0-trust.qa.ts) against the scratch database. */
export default defineConfig({
  test: { environment: 'node', include: ['scripts/qa-wave0-trust.qa.ts'], testTimeout: 60_000, hookTimeout: 60_000, fileParallelism: false },
  esbuild: { jsx: 'automatic' },
  resolve: { alias: { '@': path.resolve(__dirname, '..') } },
});
