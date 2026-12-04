/**
 * Loads a backup (backup.mjs, or a nightly backup in MAILFLOW_DATA\backups\<date>) back into a
 * MailFlow database, replacing what is there. All or nothing: one transaction, and when the
 * backup has counts.json every table's row count must match before it commits.
 *
 *   node restore-backup.mjs <backupDir> [<databaseUrl>]
 *
 * Without a database URL it restores into this server's own database (MAILFLOW_DATA\db.json, port
 * MAILFLOW_PG_PORT or 5433), which must be running (start it with MAILFLOW_PASSIVE=1 so no app or
 * job writes while it loads). Never restored, like copy-db.mjs: _prisma_migrations (each database
 * keeps its own history) and SystemState (the server switch).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import pg from 'pg';
import copyStreams from 'pg-copy-streams';
import { NEVER_COPIED } from './copy-db.mjs';

const q = (t) => `"${t.replace(/"/g, '""')}"`;

async function headerOf(file) {
  return new Promise((resolve, reject) => {
    const s = fs.createReadStream(file).pipe(createGunzip());
    let buf = '';
    s.on('data', (d) => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i >= 0) {
        s.destroy();
        resolve(buf.slice(0, i));
      }
    });
    s.on('end', () => resolve(buf));
    s.on('error', reject);
  });
}

/** Returns { tables, rows, checked }. Throws (database unchanged) on any problem. */
export async function restoreBackup(backupDir, databaseUrl) {
  const listed = JSON.parse(fs.readFileSync(path.join(backupDir, 'tables.json'), 'utf8'));
  const names = Array.isArray(listed) ? listed : Object.keys(listed);
  const countsFile = path.join(backupDir, 'counts.json');
  const expected = fs.existsSync(countsFile) ? JSON.parse(fs.readFileSync(countsFile, 'utf8')) : (Array.isArray(listed) ? null : listed);
  const tables = names.filter((t) => !NEVER_COPIED.includes(t));
  for (const t of tables) if (!fs.existsSync(path.join(backupDir, `${t}.csv.gz`))) throw new Error(`the backup is incomplete: ${t}.csv.gz is missing`);

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const present = new Set((await client.query(`select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE'`)).rows.map((r) => r.table_name));
    const missing = tables.filter((t) => !present.has(t));
    if (missing.length) throw new Error(`tables missing in the database (is it migrated?): ${missing.join(', ')}`);
    const target = [...present].filter((t) => !NEVER_COPIED.includes(t));

    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica'); // load tables in any order
    await client.query(`TRUNCATE ${target.map(q).join(', ')}`);
    for (const t of tables) {
      const file = path.join(backupDir, `${t}.csv.gz`);
      const cols = (await headerOf(file)).replace(/\r$/, '').split(',').map((c) => c.replace(/^"|"$/g, ''));
      await pipeline(fs.createReadStream(file), createGunzip(), client.query(copyStreams.from(`COPY ${q(t)} (${cols.map(q).join(', ')}) FROM STDIN WITH (FORMAT csv, HEADER)`)));
    }
    let rows = 0;
    const mismatches = [];
    for (const t of tables) {
      const n = (await client.query(`select count(*)::int n from ${q(t)}`)).rows[0].n;
      rows += n;
      if (expected && expected[t] !== undefined && n !== expected[t]) mismatches.push(`${t}: backup has ${expected[t]}, restored ${n}`);
    }
    if (mismatches.length) throw new Error(`row counts differ: ${mismatches.join('; ')}`);
    await client.query('COMMIT');
    return { tables: tables.length, rows, checked: !!expected };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end().catch(() => {});
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [dir, urlArg] = process.argv.slice(2);
  if (!dir || !fs.existsSync(path.join(dir, 'tables.json'))) {
    console.error('Usage: node restore-backup.mjs <backupDir containing tables.json> [<databaseUrl>]');
    process.exit(1);
  }
  let url = urlArg;
  if (!url) {
    const DATA = process.env.MAILFLOW_DATA || path.join(os.homedir(), 'mailflow-data');
    const db = JSON.parse(fs.readFileSync(path.join(DATA, 'db.json'), 'utf8'));
    url = `postgresql://${db.user}:${encodeURIComponent(db.password)}@127.0.0.1:${Number(process.env.MAILFLOW_PG_PORT) || 5433}/${db.database}`;
  }
  restoreBackup(dir, url).then(
    (r) => console.log(`Restored ${r.tables} tables (${r.rows} rows)${r.checked ? '; every row count matches the backup' : ' (this backup has no counts to check against)'}.`),
    (err) => {
      console.error('Restore failed, nothing was changed:', err.message);
      process.exitCode = 1;
    },
  );
}
