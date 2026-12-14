#!/usr/bin/env node
/**
 * Applies the additive migration 20261214100000_recruiter_opens_estimated (one new column with a constant
 * default, no table rewrite) to ONE server's database and records it in _prisma_migrations exactly like
 * `prisma migrate deploy` would, so a later deploy from the merged branch finds it applied and does nothing.
 *
 * Why a script and not `prisma migrate deploy`: the standby (Oracle) must get the column BEFORE the laptop
 * (logical replication does not carry DDL; the follower stalls on the first changed row of a table that has a
 * column it lacks), and the merged branch is not deployed to either server yet.
 *
 * Plain CommonJS with only `pg`, so it runs on both servers (set NODE_PATH to a node_modules that has `pg`).
 * Safe to re-run: if the column and the record are already there it says so and changes nothing.
 *
 *   node apply-column-migration.cjs --db-json=<db.json> --migration-dir=<folder with migration.sql>
 *        [--host=127.0.0.1] [--port=5433] [--line-endings=lf|crlf] [--dry-run | --confirm=<database name>]
 *
 * --line-endings: Prisma hashes the file as it sits on disk; the laptop checks out CRLF, Linux LF. Pass what
 * that server's own checkout will have, so the recorded checksum equals the one a deploy there would compute.
 * Never prints the password. Without --confirm (or with --dry-run) it opens a transaction, reports and rolls back.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Client } = require('pg');

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  return m ? [m[1], m[2] ?? true] : [a, true];
}));
const NAME = '20261214100000_recruiter_opens_estimated';

function fail(msg) { console.error('STOPPED: ' + msg); process.exit(2); }

(async () => {
  if (!args['db-json'] || !args['migration-dir']) fail('usage: --db-json=<file> --migration-dir=<folder> [--dry-run | --confirm=<db>]');
  const j = JSON.parse(fs.readFileSync(args['db-json'], 'utf8'));
  let sql = fs.readFileSync(path.join(args['migration-dir'], 'migration.sql'), 'utf8').replace(/\r\n/g, '\n');
  if (args['line-endings'] === 'crlf') sql = sql.replace(/\n/g, '\r\n');
  else if (args['line-endings'] && args['line-endings'] !== 'lf') fail('--line-endings must be lf or crlf');
  const checksum = crypto.createHash('sha256').update(sql).digest('hex');
  if (!/ALTER TABLE "RecruiterBlast" ADD COLUMN "opensEstimated" BOOLEAN NOT NULL DEFAULT false;/.test(sql)) fail('migration.sql is not the expected single ALTER TABLE.');

  const c = new Client({
    host: args.host || '127.0.0.1', port: Number(args.port || 5433),
    user: j.user, password: j.password, database: j.database, application_name: 'dc-column-migration',
  });
  await c.connect();
  const label = `${c.host}:${c.port}/${j.database}`;
  const live = args.confirm !== undefined && !args['dry-run'];
  if (live && args.confirm !== j.database) { await c.end(); fail(`--confirm must be the database name (${j.database}); nothing was written.`); }
  try {
    await c.query('BEGIN');
    await c.query("SET LOCAL lock_timeout = '5s'");
    await c.query("SET LOCAL statement_timeout = '30s'");
    const tz = (await c.query("SHOW TimeZone")).rows[0].TimeZone;
    const hasCol = (await c.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'RecruiterBlast' AND column_name = 'opensEstimated'`)).rowCount === 1;
    const rec = (await c.query('SELECT checksum, finished_at FROM "_prisma_migrations" WHERE migration_name = $1', [NAME])).rows;
    const blasts = Number((await c.query('SELECT count(*) AS n FROM "RecruiterBlast"')).rows[0].n);
    console.log(`Target ${label}  (time zone ${tz})  RecruiterBlast rows ${blasts}`);
    console.log(`Before: column ${hasCol ? 'present' : 'MISSING'}, migration record ${rec.length ? 'present' : 'absent'}, checksum to record ${checksum.slice(0, 12)}...`);
    if (hasCol && rec.length) { console.log('Nothing to do: already applied and recorded.'); await c.query('ROLLBACK'); return; }
    if (!live) {
      console.log(`Dry run (reads only): would ${hasCol ? '' : 'add the column and '}${rec.length ? '' : 'record the migration'}. Nothing written.`);
      await c.query('ROLLBACK');
      return;
    }
    if (!hasCol) await c.query(sql);
    if (!rec.length) {
      await c.query(
        'INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count) VALUES ($1, $2, now(), $3, NULL, NULL, now(), 1)',
        [crypto.randomUUID(), checksum, NAME],
      );
    }
    const col = (await c.query(`SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'RecruiterBlast' AND column_name = 'opensEstimated'`)).rows[0];
    const falseCount = Number((await c.query('SELECT count(*) AS n FROM "RecruiterBlast" WHERE NOT "opensEstimated"')).rows[0].n);
    const recAfter = Number((await c.query('SELECT count(*) AS n FROM "_prisma_migrations" WHERE migration_name = $1', [NAME])).rows[0].n);
    if (!col || col.data_type !== 'boolean' || col.is_nullable !== 'NO' || col.column_default !== 'false') throw new Error('column does not look as expected: ' + JSON.stringify(col));
    if (falseCount !== blasts) throw new Error(`default check failed: ${falseCount} of ${blasts} rows are false`);
    if (recAfter !== 1) throw new Error('migration record count is ' + recAfter);
    console.log(`After: column ${col.data_type} NOT NULL default ${col.column_default}, all ${blasts} rows false, record present.`);
    await c.query('COMMIT');
    console.log('COMMITTED.');
  } catch (e) {
    try { await c.query('ROLLBACK'); } catch { /* connection may be gone */ }
    console.error('STOPPED: ' + e.message + ' (rolled back, nothing written).');
    process.exitCode = 2;
  } finally {
    await c.end().catch(() => {});
  }
})();
