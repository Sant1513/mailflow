/**
 * The mailbox readers, run from this laptop while it is on STANDBY, so the cloud (Vercel + Supabase) does almost nothing for them:
 * every 10 minutes it syncs every connected mailbox's inbox (lib/gmail/syncAll.ts), reads their received mail for replies to MailFlow
 * sends (lib/gmail/replyScan.ts, the safety net for backup mailboxes) and scans them for bounce notices (lib/email/bounceScan.ts),
 * straight on the CLOUD database with the app's own code. Not a server switch: MailFlow stays on the cloud, nothing is copied.
 *
 * Started and stopped by start.mjs (a child process, like the recruiter sender):
 *   node --import tsx laptop-server/scan-runner.ts
 * with DATABASE_URL = the cloud database and the secrets from mailflow-data\app.env (ENCRYPTION_KEY for the mailbox tokens, Google
 * client). While the laptop is the active server the app runs these jobs itself (start.mjs JOBS) and this runner is stopped.
 *
 * Each reader remembers how far it has read in every mailbox, and the cloud's own timer only reads a mailbox that nobody has touched for
 * 25-40 minutes ("stale"): while this runner is alive the cloud's calls are one tiny query each, and when the laptop is off the mailboxes
 * go stale and the cloud takes over by itself. Nothing to switch, and a crash here can leave a mailbox unread for at most that long.
 *
 * Writing "stop" on stdin (or start.mjs going away, which closes stdin) ends it cleanly between steps.
 */
import { prisma } from '../lib/db/client';
import { runGmailSync } from '../lib/gmail/syncAll';
import { runReplyScan } from '../lib/gmail/replyScan';
import { runBounceScan } from '../lib/email/bounceScan';

const CYCLE_MS = 10 * 60_000;
/** The laptop has no 60 s function limit, so each step gets time to finish a backlog; the cycle just starts again after. */
const STEP_BUDGET_MS = 3 * 60_000;
/** A cycle is three steps of at most 3 minutes each. One that runs far longer is stuck on a dead network connection (a Wi-Fi drop leaves a request waiting for hours); the runner then exits and start.mjs starts a fresh one 30 s later. Meanwhile the cloud's own timer reads any mailbox that went stale. */
const WATCHDOG_MS = 25 * 60_000;

let stopping = false;
const log = (...parts: unknown[]) => console.log(new Date().toISOString(), '[scan-runner]', ...parts);

function requestStop(why: string) {
  if (stopping) return;
  stopping = true;
  log(`stopping (${why}) after the current step…`);
}
process.stdin.on('data', (d) => { if (String(d).includes('stop')) requestStop('asked by the laptop server'); });
process.stdin.on('end', () => requestStop('the laptop server went away'));
process.stdin.on('error', () => requestStop('the laptop server went away'));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(sig, () => requestStop(sig));

/** A wait that ends early when a stop is requested. */
async function idle(ms: number) {
  for (let t = 0; t < ms && !stopping; t += 500) await new Promise((r) => setTimeout(r, 500));
}

async function cycle() {
  const t0 = Date.now();
  try {
    const rep = await runReplyScan({ budgetMs: STEP_BUDGET_MS });
    if (rep.stored || rep.errors || rep.notReached.length) log(`replies: ${rep.mailboxes.length} mailboxes read, ${rep.stored} stored, ${rep.errors} errors, ${rep.notReached.length} not reached`);
  } catch (err) {
    log('reply scan failed:', err instanceof Error ? err.message : String(err));
  }
  if (stopping) return;
  try {
    const sync = await runGmailSync({ budgetMs: STEP_BUDGET_MS, stop: () => stopping });
    const stored = sync.results.reduce((n, r) => n + (r.stored ?? 0), 0);
    const errors = sync.results.filter((r) => r.errors).length;
    if (stored || errors) log(`inbox sync: ${sync.results.length} mailboxes, ${stored} stored, ${errors} with errors`);
  } catch (err) {
    log('inbox sync failed:', err instanceof Error ? err.message : String(err));
  }
  if (stopping) return;
  try {
    const b = await runBounceScan({ budgetMs: STEP_BUDGET_MS });
    if (b.notices || b.errors || b.notReached.length) log(`bounces: ${b.mailboxes.length} mailboxes, ${b.notices} notices, ${b.suppressed} suppressed, ${b.errors} errors, ${b.notReached.length} not reached`);
  } catch (err) {
    log('bounce scan failed:', err instanceof Error ? err.message : String(err));
  }
  return Date.now() - t0;
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL (the cloud database) is not set');
  if (!process.env.ENCRYPTION_KEY) throw new Error('ENCRYPTION_KEY is not set (mailflow-data\\app.env)');
  log('started: reading every connected mailbox for replies and bounces every 10 minutes.');
  while (!stopping) {
    const started = Date.now();
    const watchdog = setTimeout(() => { log(`a cycle has run for ${Math.round(WATCHDOG_MS / 60_000)} minutes (stuck on the network?); restarting the runner.`); process.exit(1); }, WATCHDOG_MS);
    const took = await cycle();
    clearTimeout(watchdog);
    if (took !== undefined && took > CYCLE_MS) log(`a cycle took ${Math.round(took / 1000)} s`);
    await idle(Math.max(30_000, CYCLE_MS - (Date.now() - started)));
  }
  log('stopped.');
}

main()
  .catch((err) => {
    log('could not run:', err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect().catch(() => undefined);
    process.exit();
  });
