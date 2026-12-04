/**
 * Writes a backup of the whole MailFlow database: every table of the public schema as gzipped CSV
 * (<table>.csv.gz), plus tables.json (the table names) and counts.json (rows per table).
 *
 * The whole backup is read from ONE snapshot (a single read-only transaction), so a backup taken
 * while the app is running is still consistent across tables: a send and its recipients, a user
 * and their sessions. The folder appears under its final name only when it is complete.
 * restore-backup.mjs loads it back and checks every count.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createGzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import pg from 'pg';
import copyStreams from 'pg-copy-streams';

const q = (t) => `"${t.replace(/"/g, '""')}"`;

/** Returns { tables, rows }. Throws, leaving no half-written folder under `dir`, on any problem. */
export async function writeBackup(connectionString, dir) {
  const tmp = `${dir}.partial`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const client = new pg.Client({ connectionString });
  await client.connect();
  const counts = {};
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows } = await client.query(`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`);
    for (const { table_name: t } of rows) {
      counts[t] = (await client.query(`select count(*)::int n from ${q(t)}`)).rows[0].n;
      const stream = client.query(copyStreams.to(`COPY ${q(t)} TO STDOUT WITH (FORMAT csv, HEADER)`));
      await pipeline(stream, createGzip(), fs.createWriteStream(path.join(tmp, `${t}.csv.gz`)));
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  } finally {
    await client.end().catch(() => {});
  }
  fs.writeFileSync(path.join(tmp, 'tables.json'), JSON.stringify(Object.keys(counts)));
  fs.writeFileSync(path.join(tmp, 'counts.json'), JSON.stringify(counts));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
  return { tables: Object.keys(counts).length, rows: Object.values(counts).reduce((a, b) => a + b, 0) };
}
