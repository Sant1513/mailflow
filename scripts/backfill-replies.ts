/**
 * Brings in replies to MailFlow sends that were never read because the mailbox's inbox sync did not run
 * (lib/gmail/backfill.ts). Reads each connected mailbox's received mail since its first MailFlow send and stores what live sync
 * would have stored. Without --apply it only reads and reports (nothing is written).
 *
 *   npx tsx scripts/backfill-replies.ts                       report only, every mailbox that sent anything
 *   npx tsx scripts/backfill-replies.ts --apply               store them
 *   npx tsx scripts/backfill-replies.ts --email=a@b.com       one mailbox
 *   npx tsx scripts/backfill-replies.ts --days=60             look back at most 60 days (default 120)
 *   npx tsx scripts/backfill-replies.ts --from=2026-09-01 --to=2026-09-15   one date slice (for a mailbox with more than 20,000 messages; marks and cursor stay)
 *
 * Runs against production through mailflow-data/supabase.env and app.env (database url, Google client, encryption key).
 */
import { readFileSync, writeFileSync } from 'node:fs';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const apply = process.argv.includes('--apply');
const only = arg('email')?.toLowerCase();
const maxDays = Number(arg('days') ?? 120);
const reportFile = arg('report');
const fromDate = arg('from');
const toDate = arg('to');

function loadEnv(file: string, rename: Record<string, string> = {}, only?: string[]) {
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z_0-9]+)=(.*)$/.exec(line.trim());
    if (!m || (only && !only.includes(m[1]!))) continue;
    process.env[rename[m[1]!] ?? m[1]!] = m[2]!.replace(/^"|"$/g, '');
  }
}

async function main() {
  loadEnv('C:/Users/abhis/mailflow-data/app.env', {}, ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'ENCRYPTION_KEY', 'NEXTAUTH_URL', 'NEXT_PUBLIC_APP_URL', 'ALLOWED_EMAIL_DOMAIN', 'GEMINI_API_KEY']);
  loadEnv('C:/Users/abhis/mailflow-data/supabase.env', { SUPABASE_DATABASE_URL: 'DATABASE_URL', SUPABASE_DIRECT_URL: 'DIRECT_URL' }, ['SUPABASE_DATABASE_URL', 'SUPABASE_DIRECT_URL']);
  // The cloud link is made for short serverless calls (one connection, 10 s wait). A long read of a big mailbox needs a few connections and patience,
  // or a busy moment shows up as "timed out fetching a connection" and stops the mailbox.
  const dbUrl = new URL(process.env.DATABASE_URL!);
  dbUrl.searchParams.set('connection_limit', '4');
  dbUrl.searchParams.set('pool_timeout', '120');
  process.env.DATABASE_URL = dbUrl.toString();
  const { prisma } = await import('../lib/db/client');
  const { backfillMailbox } = await import('../lib/gmail/backfill');

  const senders = await prisma.recruiterBlastGroup.groupBy({ by: ['accountId'], where: { status: 'SENT', accountId: { not: null } }, _min: { sentAt: true } });
  const jobSenders = await prisma.emailJob.groupBy({ by: ['emailProviderAccountId'], where: { sentAt: { not: null } }, _min: { sentAt: true } }).catch(() => []);
  const first = new Map<string, number>();
  for (const s of senders) if (s.accountId && s._min.sentAt) first.set(s.accountId, s._min.sentAt.getTime());
  for (const s of jobSenders) {
    const id = s.emailProviderAccountId;
    const t = s._min.sentAt?.getTime();
    if (id && t) first.set(id, Math.min(first.get(id) ?? t, t));
  }
  const accounts = (await prisma.emailProviderAccount.findMany({ where: { id: { in: [...first.keys()] }, status: 'CONNECTED', refreshTokenEnc: { not: null }, ...(only ? { emailAddress: only } : {}) }, orderBy: { emailAddress: 'asc' } }));
  console.log(`${apply ? 'APPLY' : 'REPORT ONLY'}: ${accounts.length} mailbox(es), looking back at most ${maxDays} days.\n`);

  const cutoff = Date.now() - maxDays * 86_400_000;
  const totals = { listed: 0, stored: 0, human: 0, auto: 0, reports: 0, other: 0, errors: 0 };
  const rows: string[] = ['mailbox,received,from,subject,classification'];
  for (const a of accounts) {
    const sinceMs = fromDate ? Date.parse(`${fromDate}T00:00:00Z`) : Math.max(cutoff, (first.get(a.id) ?? Date.now()) - 86_400_000);
    const untilMs = toDate ? Date.parse(`${toDate}T00:00:00Z`) : undefined;
    const t0 = Date.now();
    try {
      const r = await backfillMailbox(a, { sinceMs, untilMs, dryRun: !apply });
      const by = (cls: string[]) => r.preview.filter((p) => cls.includes(p.classification)).length;
      const human = by(['HUMAN_REPLY']);
      const auto = by(['OUT_OF_OFFICE', 'AUTO_REPLY']);
      const reports = by(['BOUNCE', 'DELIVERY_FAILURE']);
      const other = r.preview.length - human - auto - reports;
      totals.listed += r.listed; totals.stored += r.stored; totals.human += human; totals.auto += auto; totals.reports += reports; totals.other += other; totals.errors += r.errors.length;
      for (const p of r.preview) rows.push([a.emailAddress, p.at.toISOString(), p.from, `"${p.subject.replace(/"/g, "'")}"`, p.classification].join(','));
      console.log(
        `${a.emailAddress.padEnd(34)} since ${new Date(sinceMs).toISOString().slice(0, 10)}  inbox=${String(r.listed).padStart(5)}  ` +
          (apply ? `stored=${r.stored} dup=${r.duplicates} ignored=${r.ignored}` : `replies=${human} auto=${auto} bounces=${reports} other=${other} (of ${r.preview.length} that belong to MailFlow)`) +
          `  ${r.cursorSet ? 'cursor set  ' : ''}${r.capped ? 'CAPPED (older mail not read; use --from/--to slices)  ' : ''}${r.errors.length ? `ERRORS ${r.errors.length}: ${r.errors[0]!.slice(0, 120)}  ` : ''}${Math.round((Date.now() - t0) / 1000)}s`,
      );
    } catch (err) {
      totals.errors += 1;
      console.log(`${a.emailAddress.padEnd(34)} FAILED ${String((err as Error).message ?? err).slice(0, 160)}`);
    }
  }
  console.log(`\nTOTAL inbox messages read ${totals.listed}; ${apply ? `stored ${totals.stored}` : `would store: replies ${totals.human}, automatic ${totals.auto}, bounce notices ${totals.reports}, other ${totals.other}`}; errors ${totals.errors}`);
  if (reportFile && !apply) writeFileSync(reportFile, rows.join('\n'));
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
