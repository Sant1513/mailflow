/**
 * One entry point for both data corrections (package C of the dashboard audit).
 *
 *   npx tsx scripts/data-corrections/run.ts <item> <command> [options]
 *
 *   item      1.11   scanner back-fill + "estimated" flag on pre-4-Dec Recruiter sends   (scanner-backfill.ts)
 *             1.12   restore the signed request that was flipped to EXPIRED               (restore-signed.ts)
 *   command   dry-run     prints counts and before/after; the database is opened READ ONLY, nothing is written
 *             backup      writes the rows that apply would change (full rows, checksummed) to --out=<new folder>
 *             apply       ONE transaction, row-count guards, aborts on any mismatch. Needs --backup=<folder> --confirm=<database name>
 *             rollback    puts the backup's values back, ONE transaction, same guards.  Needs --backup=<folder> --confirm=<database name>
 *
 * Database: DC_DATABASE_URL=postgresql://..., or --db-json=<path to mailflow-data/db.json> [--host=127.0.0.1] [--port=5433].
 * Options per item are listed in README.md. Nothing here prints a password or personal data.
 */
import { GuardError, parseArgs } from './common';
import * as scanner from './scanner-backfill';
import * as signed from './restore-signed';

const COMMANDS = ['dry-run', 'backup', 'apply', 'rollback'] as const;
type Command = (typeof COMMANDS)[number];

export async function run(argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  const [item, command] = args.words;
  const mod = item === '1.11' ? scanner : item === '1.12' ? signed : null;
  if (!mod || !COMMANDS.includes(command as Command)) {
    throw new GuardError('Usage: run.ts <1.11|1.12> <dry-run|backup|apply|rollback> [--options]  (see scripts/data-corrections/README.md)');
  }
  const fn = { 'dry-run': mod.dryRun, backup: mod.backup, apply: mod.apply, rollback: mod.rollback }[command as Command];
  await fn(args);
}

// Run only when started from the command line (the scratch verification imports this file).
if (process.argv[1] && /data-corrections[\\/]run\.ts$/.test(process.argv[1])) {
  run(process.argv.slice(2)).then(
    () => process.exit(0),
    (e: unknown) => {
      if (e instanceof GuardError) console.error(`STOPPED: ${e.message}`);
      else console.error('FAILED:', e instanceof Error ? e.message : e);
      process.exit(e instanceof GuardError ? 2 : 1);
    },
  );
}
