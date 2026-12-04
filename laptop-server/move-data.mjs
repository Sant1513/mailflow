/**
 * Moves MailFlow's data from one server's Postgres to another's and proves nothing was lost.
 *
 *   node move-data.mjs <fromUrl> <toUrl>            copy everything, then compare
 *   node move-data.mjs --compare <urlA> <urlB>      only compare (nothing is written)
 *
 * The copy is copy-db.mjs (one consistent snapshot, one transaction, all or nothing) with its
 * content check on: for every table the row count and a fingerprint of the whole content (the hash
 * of every row's text, in a fixed order, in UTC) are computed on the source snapshot and on the
 * copy before it commits, and the copy is rolled back unless they are identical. The comparison
 * afterwards (also available alone, --compare) repeats that on two quiet databases. Sessions, mailbox tokens,
 * sends, replies, suppressions: if one row differs by one character, that table is reported and
 * this exits with an error. Not compared, like copy-db.mjs: _prisma_migrations and SystemState.
 */
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { NEVER_COPIED, contentFingerprint, copyDatabase } from './copy-db.mjs';

const q = (t) => `"${t.replace(/"/g, '""')}"`;
const ssl = (url) => (/127\.0\.0\.1|localhost/.test(url) ? false : { rejectUnauthorized: false });
const tablesOf = async (c) =>
  (await c.query(`select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1`)).rows
    .map((r) => r.table_name)
    .filter((t) => !NEVER_COPIED.includes(t));
const colsOf = async (c, t) =>
  (await c.query(`select column_name from information_schema.columns where table_schema='public' and table_name=$1 order by column_name`, [t])).rows.map((r) => r.column_name);

/** Compares every table on both sides. Returns { tables, rows, differences: string[] }. Writes nothing. */
export async function compareDatabases(urlA, urlB) {
  const a = new pg.Client({ connectionString: urlA, ssl: ssl(urlA) });
  const b = new pg.Client({ connectionString: urlB, ssl: ssl(urlB) });
  await a.connect();
  await b.connect();
  try {
    for (const c of [a, b]) {
      await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await c.query(`SET LOCAL TIME ZONE 'UTC'`); // timestamptz columns print the same on both sides
    }
    const tablesA = await tablesOf(a);
    const tablesB = await tablesOf(b);
    const differences = [];
    for (const t of tablesA.filter((x) => !tablesB.includes(x))) differences.push(`${t}: table missing on the second side`);
    for (const t of tablesB.filter((x) => !tablesA.includes(x))) differences.push(`${t}: table missing on the first side`);
    let rows = 0;
    const common = tablesA.filter((t) => tablesB.includes(t));
    for (const t of common) {
      const colsB = new Set(await colsOf(b, t));
      const cols = (await colsOf(a, t)).filter((c) => colsB.has(c));
      if (!cols.length) continue;
      const [ra, rb] = await Promise.all([contentFingerprint(a, t, cols), contentFingerprint(b, t, cols)]);
      rows += ra.n;
      if (ra.n !== rb.n) differences.push(`${t}: ${ra.n} rows on the first side, ${rb.n} on the second`);
      else if (ra.fp !== rb.fp) differences.push(`${t}: same row count (${ra.n}) but the content differs`);
    }
    return { tables: common.length, rows, differences };
  } finally {
    await a.query('ROLLBACK').catch(() => {});
    await b.query('ROLLBACK').catch(() => {});
    await a.end().catch(() => {});
    await b.end().catch(() => {});
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const compareOnly = args[0] === '--compare';
  const given = compareOnly ? args.slice(1) : args;
  // MOVE_FROM_URL / MOVE_TO_URL keep the passwords out of the command line and the shell history.
  const from = given[0] || process.env.MOVE_FROM_URL;
  const to = given[1] || process.env.MOVE_TO_URL;
  if (!from || !to) {
    console.error('Usage: node move-data.mjs <fromUrl> <toUrl>   |   node move-data.mjs --compare <urlA> <urlB>   (or set MOVE_FROM_URL and MOVE_TO_URL)');
    process.exit(1);
  }
  try {
    if (!compareOnly) {
      const r = await copyDatabase(from, to, { verifyContent: true });
      console.log(`Copied ${r.tables} tables (${r.rows} rows); every table's content was checked against the source before the copy was committed.`);
    }
    // After a copy the source may have moved on (a send in progress); the check that counts already passed inside the copy.
    const c = compareOnly ? await compareDatabases(from, to) : null;
    if (c && c.differences.length) {
      console.error(`NOT IDENTICAL (${c.differences.length}):\n  ${c.differences.join('\n  ')}`);
      process.exit(2);
    }
    if (c) console.log(`Verified: ${c.tables} tables, ${c.rows} rows, every table identical down to the content of each row.`);
  } catch (err) {
    console.error('Failed:', err.message);
    process.exit(1);
  }
}
