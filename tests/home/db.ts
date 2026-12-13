import { describe } from 'vitest';

/**
 * Integration tests for lib/home run against a REAL Postgres: a scratch one, never production.
 *
 *   HOME_TEST_DB=postgresql://postgres:pw@127.0.0.1:5514/maild?schema=public npx vitest run tests/home
 *
 * Without HOME_TEST_DB they are skipped, so `npm test` stays green on a machine with no scratch database.
 * The URL must point at 127.0.0.1 on port 5510-5519: the laptop's live database (5433) is refused on purpose.
 * Foreign keys are switched off while seeding (a transaction with session_replication_role = replica), so a
 * test can insert just the rows it needs; every test world has its own organisation id and removes its rows.
 */
export const HOME_DB = process.env.HOME_TEST_DB;

if (HOME_DB && !/^postgres(ql)?:\/\/[^/]*@?127\.0\.0\.1:551\d\//.test(HOME_DB)) {
  throw new Error('HOME_TEST_DB must be a scratch Postgres on 127.0.0.1:5510-5519 (never the live database).');
}
if (HOME_DB) {
  process.env.DATABASE_URL = HOME_DB;
  process.env.DIRECT_URL = HOME_DB;
}

export const describeDb = HOME_DB ? describe : describe.skip;

let counter = 0;
/** A short unique id for seeded rows. */
export const uid = (prefix: string) => `${prefix}_${Date.now().toString(36)}${(counter++).toString(36)}`;

export const minutes = (m: number) => m * 60_000;
export const hours = (h: number) => h * 3_600_000;
export const days = (d: number) => d * 86_400_000;
