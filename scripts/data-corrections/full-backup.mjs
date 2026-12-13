/**
 * Whole-database backup, on demand, before a data correction: every table as gzipped CSV in one consistent snapshot,
 * with row counts (the same format as the server's nightly backup, laptop-server/backup.mjs, which this calls).
 * pg_dump is not installed on this machine, so this is the "backup of the database" the runbook asks for.
 * Restore (last resort, replaces everything): node laptop-server/restore-backup.mjs <folder>
 *
 *   node scripts/data-corrections/full-backup.mjs --db-json=C:\Users\abhis\mailflow-data\db.json --out=<new folder>
 *   (or DC_DATABASE_URL=postgresql://... instead of --db-json; --laptop-server=<folder> if laptop-server is elsewhere)
 *
 * Read only. Prints the folder, table count and row count; never the connection string.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const i = a.indexOf('='); return i < 0 ? [a.slice(2), true] : [a.slice(2, i), a.slice(i + 1)]; }));
const here = path.dirname(fileURLToPath(import.meta.url));
const laptopServer = typeof flags['laptop-server'] === 'string' ? flags['laptop-server'] : path.join(here, '..', '..', 'laptop-server');

let url = process.env.DC_DATABASE_URL;
if (!url && typeof flags['db-json'] === 'string') {
  const j = JSON.parse(fs.readFileSync(flags['db-json'], 'utf8'));
  url = `postgresql://${encodeURIComponent(j.user)}:${encodeURIComponent(j.password)}@${flags.host ?? '127.0.0.1'}:${flags.port ?? '5433'}/${encodeURIComponent(j.database)}`;
}
const out = flags.out;
if (!url || typeof out !== 'string') {
  console.error('Usage: node scripts/data-corrections/full-backup.mjs --db-json=<db.json> --out=<new folder>   (or DC_DATABASE_URL=...)');
  process.exit(2);
}
if (fs.existsSync(out)) {
  console.error(`STOPPED: ${out} already exists; pick a new folder.`);
  process.exit(2);
}
const { writeBackup } = await import(pathToFileURL(path.join(laptopServer, 'backup.mjs')).href);
const r = await writeBackup(url.replace(/\?.*$/, ''), out);
console.log(`Backup written to ${out}: ${r.tables} tables, ${r.rows.toLocaleString('en-US')} rows.`);
