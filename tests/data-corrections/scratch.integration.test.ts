import { describe, expect, it } from 'vitest';
import { runScenarios } from '../../scripts/data-corrections/verify-scratch';

/**
 * The full rehearsal (dry-run, backup, every guard, apply, rollback, re-run) against a scratch Postgres with synthetic data.
 * Skipped unless DC_SCRATCH_DATABASE_URL points at one (127.0.0.1, not port 5432/5433, database named mf_dc*):
 *
 *   $env:DC_SCRATCH_DATABASE_URL = 'postgresql://scratch@127.0.0.1:5513/mf_dc'; npx vitest run tests/data-corrections
 */
const url = process.env.DC_SCRATCH_DATABASE_URL;

describe.skipIf(!url)('data corrections on a scratch database', () => {
  it('every check passes', async () => {
    const checks = await runScenarios(url!);
    const failed = checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
    expect(failed).toEqual([]);
    expect(checks.length).toBeGreaterThan(100);
  }, 300_000);
});
