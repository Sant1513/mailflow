import { defineConfig } from 'vitest/config';
import path from 'node:path';

/**
 * The integration tests of the dashboard-audit package E (tests/integration): they run the REAL functions against a SCRATCH Postgres
 * (never production). Start one (docs: scripts/pkg-e-scratch-db.md), then:
 *
 *   $env:PKG_E_SCRATCH_DB = 'postgresql://scratch:pw@127.0.0.1:5515/mailflow_e'
 *   npx vitest run -c vitest.scratch.config.ts
 *
 * Serial on purpose: every file seeds into the same scratch database.
 */
export default defineConfig({
  test: { environment: 'node', include: ['tests/integration/**/*.test.ts'], fileParallelism: false, testTimeout: 120_000, hookTimeout: 120_000 },
  esbuild: { jsx: 'automatic' },
  resolve: { alias: { '@': path.resolve(__dirname, '.') } },
});
