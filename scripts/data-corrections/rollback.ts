/**
 * Rollback for either data correction: reads the backup folder, sees which correction it belongs to, and puts its
 * values back (one transaction, row-count guards, refuses to touch rows that were changed by anyone else since).
 *
 *   npx tsx scripts/data-corrections/rollback.ts --backup=<folder used by apply> --confirm=<database name> --db-json=<db.json>
 *
 * Same as `run.ts 1.11 rollback ...` / `run.ts 1.12 rollback ...`, picked by the folder's manifest.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { GuardError, parseArgs, strFlag, type Manifest } from './common';
import { run } from './run';

const args = parseArgs(process.argv.slice(2));
const dir = strFlag(args, 'backup');
(async () => {
  if (!dir) throw new GuardError('rollback needs --backup=<folder>.');
  const mf = path.join(dir, 'manifest.json');
  if (!fs.existsSync(mf)) throw new GuardError(`${mf} is missing.`);
  const m = JSON.parse(fs.readFileSync(mf, 'utf8')) as Manifest;
  await run([m.correction, 'rollback', ...process.argv.slice(2).filter((a) => a.startsWith('--'))]);
})().then(
  () => process.exit(0),
  (e: unknown) => {
    if (e instanceof GuardError) console.error(`STOPPED: ${e.message}`);
    else console.error('FAILED:', e instanceof Error ? e.message : e);
    process.exit(e instanceof GuardError ? 2 : 1);
  },
);
