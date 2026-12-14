/**
 * 1.11  Apply the scanner rule to history, and mark old Recruiter opens "estimated"  (dashboard audit G18, REC-10, DASH-07).
 *
 * A. Campaign / Quick Send opens (EmailTrackingEvent). The `automated` flag is set when a hit arrives, by
 *    lib/email/botDetect.ts. The rule has been tightened since (4 Dec 2026: Apple Mail Privacy Protection, Microsoft's
 *    Defender fleet, "within a minute of sending"), and older hits were never re-judged, so machine opens still count
 *    as people. This runs the CURRENT rule (the same function the write path uses) over every stored open and sets
 *    automated = true (+ the reason) on the ones it recognises. It only ever flags: a hit that is flagged already is
 *    left alone, and nothing is ever un-flagged. Re-running finds nothing left to do.
 *
 * B. Recruiter Bulk Send opens. Before 4 Dec 2026 10:09 UTC (15:39 IST) the pixel kept only a counter and two times per message (no
 *    per-hit record), so those opens can only be estimated by lib/recruiterSend/opens.ts. Those counters are NOT
 *    rewritten (the pages re-derive the number when they read it). What is stored is a flag per send,
 *    RecruiterBlast.opensEstimated (additive migration 20261214100000), set on every send that has at least one message
 *    whose first open was recorded before the cut-off. The pages can then show an "estimated" badge.
 *
 * Commands (all through run.ts, see README.md):  dry-run | backup | apply | rollback
 */
import { automatedReason, type TrackingHit } from '../../lib/email/botDetect';
import {
  GuardError, checkSameDatabase, columnExists, connect, currentDatabase, dumpRows, expectRows, fmt, insertAudit, intFlag, loadBackup,
  readJson, readOnly, requireConfirm, resolveTarget, sha256, strFlag, writeBackup, writeJson, writeTx, SCRIPT_VERSION,
  type Args, type Tx,
} from './common';

/**
 * The first hit stored whole in RecruiterBlastOpenEvent on production: 4 Dec 2026 10:09:28.448 UTC (15:39 IST), just after commit bcbf28b
 * (15:16 IST) went live. Written the way the database stores it, a UTC wall-clock time. The last open the old pixel recorded is 10:05:57.
 * Opens first recorded before this instant have no per-hit evidence and are estimates.
 */
export const RECRUITER_EXACT_FROM = '2026-12-04 10:09:28.448';

type EventType = 'OPEN' | 'CLICK';

interface EventRow {
  id: string;
  type: EventType;
  userAgent: string | null;
  automated: boolean;
  automatedReason: string | null;
  jobId: string;
  email: string;
  org: string;
  month: string;
  createdMs: number;
  sentMs: number | null;
}

export interface FlagEvent { id: string; reason: string; org: string }

export interface BlastRow { id: string; org: string; flagged: boolean; preGroups: number; postGroups: number; preOpens: number }

export interface Plan {
  includeClicks: boolean;
  cutoff: string;
  columnPresent: boolean;
  events: {
    scanned: number;
    openScanned: number;
    clickScanned: number;
    alreadyFlagged: number;
    flaggedButRuleSaysPerson: number;
    toFlag: FlagEvent[];
    clickWouldFlagNotApplied: number;
    byReason: Record<string, number>;
    before: { humanOpenEvents: number; sendsOpenedByPerson: number; recipientsOpenedByPerson: number };
    after: { humanOpenEvents: number; sendsOpenedByPerson: number; recipientsOpenedByPerson: number };
    byMonth: Record<string, { before: number; after: number }>;
  };
  blasts: {
    total: number;
    withGroups: number;
    withOpens: number;
    alreadyEstimated: number;
    toFlag: { id: string; org: string }[];
    straddling: number;
    preOnly: number;
    postOnly: number;
    preGroups: number;
    preOpenCount: number;
    firstStoredHit: string | null;
  };
  planHash: string;
}

// ───────────────────────────── plan (read only) ─────────────────────────────

const PAGE = 5000;

async function* eventPages(tx: Tx): AsyncGenerator<EventRow[]> {
  let last = '';
  for (;;) {
    const rows = await tx.$queryRawUnsafe<
      { id: string; type: string; userAgent: string | null; automated: boolean; automatedReason: string | null; jobId: string; email: string; org: string; month: string; createdMs: bigint; sentMs: bigint | null }[]
    >(
      `SELECT e.id, e.type, e."userAgent", e.automated, e."automatedReason", e."emailJobId" AS "jobId", lower(e.email) AS email,
              c."organizationId" AS org, to_char(e."createdAt", 'YYYY-MM') AS month,
              (extract(epoch from e."createdAt") * 1000)::bigint AS "createdMs",
              (extract(epoch from j."sentAt") * 1000)::bigint AS "sentMs"
         FROM "EmailTrackingEvent" e
         JOIN "Campaign" c ON c.id = e."campaignId"
         LEFT JOIN "EmailJob" j ON j.id = e."emailJobId"
        WHERE e.type IN ('OPEN', 'CLICK') AND e.id > $1
        ORDER BY e.id LIMIT ${PAGE}`,
      last,
    );
    if (!rows.length) return;
    last = rows[rows.length - 1]!.id;
    yield rows.map((r) => ({ ...r, type: r.type as EventType, createdMs: Number(r.createdMs), sentMs: r.sentMs === null ? null : Number(r.sentMs) }));
    if (rows.length < PAGE) return;
  }
}

/** What the current rule says about one stored hit. The same call the write path makes (lib/email/trackingEvents.ts). */
export function judge(e: Pick<EventRow, 'type' | 'userAgent' | 'createdMs' | 'sentMs'>): string | null {
  const hit: TrackingHit = { type: e.type, userAgent: e.userAgent, sentAt: e.sentMs === null ? null : new Date(e.sentMs), at: new Date(e.createdMs) };
  return automatedReason(hit);
}

export async function buildPlan(tx: Tx, opts: { includeClicks: boolean; cutoff: string }): Promise<Plan> {
  // ── A. events ──
  const toFlag: FlagEvent[] = [];
  const byReason: Record<string, number> = {};
  const byMonth: Record<string, { before: number; after: number }> = {};
  const jobsBefore = new Set<string>(), jobsAfter = new Set<string>(), emailsBefore = new Set<string>(), emailsAfter = new Set<string>();
  let scanned = 0, openScanned = 0, clickScanned = 0, alreadyFlagged = 0, flaggedButRuleSaysPerson = 0, clickWouldFlagNotApplied = 0;
  let humanBefore = 0, humanAfter = 0;
  for await (const page of eventPages(tx)) {
    for (const e of page) {
      scanned++;
      if (e.type === 'OPEN') openScanned++; else clickScanned++;
      const reason = judge(e);
      if (e.automated) {
        alreadyFlagged++;
        if (!reason) flaggedButRuleSaysPerson++; // left flagged: this script never un-flags
      }
      const applicable = e.type === 'OPEN' || opts.includeClicks;
      const willFlag = !e.automated && !!reason && applicable;
      if (!e.automated && reason && !applicable) clickWouldFlagNotApplied++;
      if (willFlag) {
        toFlag.push({ id: e.id, reason: reason!, org: e.org });
        byReason[reason!] = (byReason[reason!] ?? 0) + 1;
      }
      if (e.type === 'OPEN') {
        const m = (byMonth[e.month] ??= { before: 0, after: 0 });
        if (!e.automated) { humanBefore++; m.before++; jobsBefore.add(e.jobId); emailsBefore.add(e.email); }
        if (!e.automated && !willFlag) { humanAfter++; m.after++; jobsAfter.add(e.jobId); emailsAfter.add(e.email); }
      }
    }
  }
  toFlag.sort((a, b) => (a.id < b.id ? -1 : 1));

  // ── B. Recruiter sends ──
  const columnPresent = await columnExists(tx, 'RecruiterBlast', 'opensEstimated');
  const rows = await tx.$queryRawUnsafe<{ id: string; org: string; flagged: boolean; preGroups: number; postGroups: number; preOpens: number }[]>(
    `SELECT b.id, b."organizationId" AS org, ${columnPresent ? 'b."opensEstimated"' : 'false'} AS flagged,
            (count(*) FILTER (WHERE g."openCount" > 0 AND (g."firstOpenedAt" IS NULL OR g."firstOpenedAt" < $1::timestamp)))::int AS "preGroups",
            (count(*) FILTER (WHERE g."openCount" > 0 AND g."firstOpenedAt" >= $1::timestamp))::int AS "postGroups",
            (coalesce(sum(g."openCount") FILTER (WHERE g."openCount" > 0 AND (g."firstOpenedAt" IS NULL OR g."firstOpenedAt" < $1::timestamp)), 0))::int AS "preOpens"
       FROM "RecruiterBlast" b
       LEFT JOIN "RecruiterBlastGroup" g ON g."blastId" = b.id
      GROUP BY b.id ORDER BY b.id`,
    opts.cutoff,
  );
  const withGroups = (await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(DISTINCT "blastId")::int AS n FROM "RecruiterBlastGroup"`))[0]!.n;
  const firstHit = (await tx.$queryRawUnsafe<{ t: string | null }[]>(`SELECT to_char(min(at), 'YYYY-MM-DD HH24:MI:SS.MS') AS t FROM "RecruiterBlastOpenEvent"`))[0]!.t;
  const blasts = rows as BlastRow[];
  const toFlagBlasts = blasts.filter((b) => b.preGroups > 0 && !b.flagged).map((b) => ({ id: b.id, org: b.org }));

  const events = {
    scanned, openScanned, clickScanned, alreadyFlagged, flaggedButRuleSaysPerson, toFlag, clickWouldFlagNotApplied, byReason,
    before: { humanOpenEvents: humanBefore, sendsOpenedByPerson: jobsBefore.size, recipientsOpenedByPerson: emailsBefore.size },
    after: { humanOpenEvents: humanAfter, sendsOpenedByPerson: jobsAfter.size, recipientsOpenedByPerson: emailsAfter.size },
    byMonth,
  };
  const blastStats = {
    total: blasts.length,
    withGroups,
    withOpens: blasts.filter((b) => b.preGroups + b.postGroups > 0).length,
    alreadyEstimated: blasts.filter((b) => b.flagged).length,
    toFlag: toFlagBlasts,
    straddling: blasts.filter((b) => b.preGroups > 0 && b.postGroups > 0).length,
    preOnly: blasts.filter((b) => b.preGroups > 0 && b.postGroups === 0).length,
    postOnly: blasts.filter((b) => b.preGroups === 0 && b.postGroups > 0).length,
    preGroups: blasts.reduce((a, b) => a + b.preGroups, 0),
    preOpenCount: blasts.reduce((a, b) => a + b.preOpens, 0),
    firstStoredHit: firstHit,
  };
  const planHash = sha256(JSON.stringify({ v: 1, cutoff: opts.cutoff, clicks: opts.includeClicks, e: toFlag.map((x) => [x.id, x.reason]), b: toFlagBlasts.map((x) => x.id) }));
  return { includeClicks: opts.includeClicks, cutoff: opts.cutoff, columnPresent, events, blasts: blastStats, planHash };
}

// ───────────────────────────── report ─────────────────────────────

export function report(p: Plan, title: string): string {
  const e = p.events, b = p.blasts;
  const L: string[] = [];
  const row = (k: string, v: string | number) => L.push(`  ${k.padEnd(58)} ${typeof v === 'number' ? fmt(v) : v}`);
  L.push(title);
  L.push('');
  L.push('A. Campaign / Quick Send opens (EmailTrackingEvent, scanner rule = lib/email/botDetect.ts)');
  row('events looked at (OPEN + CLICK)', e.scanned);
  row('  OPEN events', e.openScanned);
  row('  CLICK events', e.clickScanned);
  row('already flagged as machine (kept, never un-flagged)', e.alreadyFlagged);
  row('  of which the current rule would call a person (kept)', e.flaggedButRuleSaysPerson);
  row(`WOULD BE FLAGGED NOW (${p.includeClicks ? 'OPEN + CLICK' : 'OPEN only'})`, e.toFlag.length);
  for (const [reason, n] of Object.entries(e.byReason).sort((a, b2) => b2[1] - a[1])) row(`  ${reason.slice(0, 52)}`, n);
  if (!p.includeClicks) row('CLICK events the rule would flag (not touched; --include-clicks)', e.clickWouldFlagNotApplied);
  L.push('');
  L.push('  What the open figures become (all time, OPEN events a person made):');
  L.push(`    events counted as people        ${fmt(e.before.humanOpenEvents).padStart(8)}  ->  ${fmt(e.after.humanOpenEvents).padStart(8)}`);
  L.push(`    sends opened by a person        ${fmt(e.before.sendsOpenedByPerson).padStart(8)}  ->  ${fmt(e.after.sendsOpenedByPerson).padStart(8)}`);
  L.push(`    recipients who opened           ${fmt(e.before.recipientsOpenedByPerson).padStart(8)}  ->  ${fmt(e.after.recipientsOpenedByPerson).padStart(8)}`);
  L.push('  By month of the open (UTC), events counted as people:');
  for (const [m, v] of Object.entries(e.byMonth).sort()) L.push(`    ${m}  ${fmt(v.before).padStart(7)}  ->  ${fmt(v.after).padStart(7)}`);
  L.push('');
  L.push(`B. Recruiter Bulk Send: mark opens recorded before ${p.cutoff} UTC as estimated (RecruiterBlast.opensEstimated)`);
  row('column RecruiterBlast.opensEstimated in this database', p.columnPresent ? 'present' : 'MISSING (deploy migration 20261214100000 first; dry-run still works)');
  row('first hit kept whole in RecruiterBlastOpenEvent (UTC)', b.firstStoredHit ?? '(none)');
  if (b.firstStoredHit && b.firstStoredHit !== p.cutoff) L.push(`  WARNING: the cut-off (${p.cutoff}) is not the first stored hit (${b.firstStoredHit}). Check --cutoff before applying.`);
  row('sends in total', b.total);
  row('  with at least one message', b.withGroups);
  row('  with any counted open', b.withOpens);
  row('already marked estimated', b.alreadyEstimated);
  row('WOULD BE MARKED ESTIMATED', b.toFlag.length);
  row('  of which only pre-cut-off opens', b.preOnly);
  row('  of which also have exact opens after it', b.straddling);
  row('sends left alone (all opens recorded exactly, after the cut-off)', b.postOnly);
  row('messages with a pre-cut-off first open (their counters stay)', b.preGroups);
  row('  stored open counter on those messages (not rewritten)', b.preOpenCount);
  L.push('');
  L.push(`plan hash ${p.planHash.slice(0, 16)}  (apply refuses to run if the data no longer gives this hash)`);
  return L.join('\n');
}

// ───────────────────────────── commands ─────────────────────────────

function optionsOf(args: Args): { includeClicks: boolean; cutoff: string } {
  const cutoff = strFlag(args, 'cutoff') ?? RECRUITER_EXACT_FROM;
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,3})?$/.test(cutoff)) throw new GuardError('--cutoff must look like "2026-12-04 10:09:28.448" (UTC)');
  return { includeClicks: args.flags['include-clicks'] === true, cutoff };
}

export async function dryRun(args: Args): Promise<Plan> {
  const target = resolveTarget(args);
  const prisma = connect(target);
  try {
    const plan = await readOnly(prisma, (tx) => buildPlan(tx, optionsOf(args)));
    console.log(report(plan, `1.11 SCANNER BACK-FILL: DRY RUN. Nothing is written. Database ${target.label}`));
    return plan;
  } finally {
    await prisma.$disconnect();
  }
}

export async function backup(args: Args): Promise<void> {
  const target = resolveTarget(args);
  const out = strFlag(args, 'out');
  if (!out) throw new GuardError('backup needs --out=<new folder>.');
  const prisma = connect(target);
  try {
    const { plan, files } = await readOnly(prisma, async (tx) => {
      if (!(await columnExists(tx, 'RecruiterBlast', 'opensEstimated'))) throw new GuardError('RecruiterBlast.opensEstimated is missing: apply migration 20261214100000_recruiter_opens_estimated first.');
      const plan = await buildPlan(tx, optionsOf(args));
      const files = [
        { name: 'EmailTrackingEvent', table: 'EmailTrackingEvent', lines: await dumpRows(tx, 'EmailTrackingEvent', plan.events.toFlag.map((x) => x.id)) },
        { name: 'RecruiterBlast', table: 'RecruiterBlast', lines: await dumpRows(tx, 'RecruiterBlast', plan.blasts.toFlag.map((x) => x.id)) },
        { name: 'events-to-flag', table: '(plan)', lines: plan.events.toFlag.map((x) => JSON.stringify(x)) },
        { name: 'blasts-to-flag', table: '(plan)', lines: plan.blasts.toFlag.map((x) => JSON.stringify(x)) },
      ];
      return { plan, files };
    });
    const m = writeBackup(
      out,
      {
        correction: '1.11',
        scriptVersion: SCRIPT_VERSION,
        createdAtUtc: new Date().toISOString(),
        database: { host: target.host, port: target.port, name: target.database },
        planHash: plan.planHash,
        counts: { events: plan.events.toFlag.length, blasts: plan.blasts.toFlag.length },
        extra: { cutoff: plan.cutoff, includeClicks: plan.includeClicks },
      },
      files,
    );
    console.log(`Backup written to ${out}`);
    for (const [n, f] of Object.entries(m.files)) console.log(`  ${n.padEnd(20)} ${fmt(f.rows).padStart(8)} rows  sha256 ${f.sha256.slice(0, 12)}`);
    console.log(`Plan hash ${plan.planHash.slice(0, 16)}. This folder holds full rows (emails included): keep it on this laptop only.`);
  } finally {
    await prisma.$disconnect();
  }
}

export async function apply(args: Args): Promise<void> {
  const target = resolveTarget(args);
  requireConfirm(args, target);
  const dir = strFlag(args, 'backup');
  if (!dir) throw new GuardError('apply needs --backup=<folder made by the backup command>.');
  const bk = loadBackup(dir, '1.11');
  checkSameDatabase(bk.manifest, target);
  if (readJson(dir, 'applied.json')) throw new GuardError(`${dir} was already applied (applied.json exists). Take a new backup to run again.`);
  const opts = { includeClicks: bk.manifest.extra.includeClicks === true, cutoff: String(bk.manifest.extra.cutoff) };
  const expectEvents = intFlag(args, 'expect-events');
  const expectBlasts = intFlag(args, 'expect-blasts');
  const prisma = connect(target);
  try {
    const result = await writeTx(prisma, async (tx) => {
      if ((await currentDatabase(tx)) !== target.database) throw new GuardError('Connected to a different database than --confirm names.');
      if (!(await columnExists(tx, 'RecruiterBlast', 'opensEstimated'))) throw new GuardError('RecruiterBlast.opensEstimated is missing: apply migration 20261214100000_recruiter_opens_estimated first.');
      const plan = await buildPlan(tx, opts);
      const ne = plan.events.toFlag.length, nb = plan.blasts.toFlag.length;
      if (ne === 0 && nb === 0 && bk.manifest.counts.events! + bk.manifest.counts.blasts! > 0) {
        throw new GuardError('Nothing left to change, but the backup expected changes: this was probably applied already. Nothing was written.');
      }
      if (plan.planHash !== bk.manifest.planHash) {
        throw new GuardError(`The data changed since the backup was taken (plan hash ${plan.planHash.slice(0, 12)} vs ${bk.manifest.planHash.slice(0, 12)}; ${fmt(ne)} events / ${fmt(nb)} sends now vs ${fmt(bk.manifest.counts.events!)} / ${fmt(bk.manifest.counts.blasts!)} in the backup). Take a new backup.`);
      }
      if (expectEvents !== undefined) expectRows('events the plan would flag, against --expect-events', ne, expectEvents);
      if (expectBlasts !== undefined) expectRows('sends the plan would mark, against --expect-blasts', nb, expectBlasts);

      // Lock exactly the rows we are about to change, and re-check they are still in the "before" state.
      if (ne) {
        const locked = await tx.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM "EmailTrackingEvent" WHERE id = ANY($1::text[]) AND automated = false FOR UPDATE`, plan.events.toFlag.map((x) => x.id));
        expectRows('events locked that are still unflagged', locked.length, ne);
        const n = await tx.$executeRawUnsafe(
          `UPDATE "EmailTrackingEvent" t SET automated = true, "automatedReason" = v.reason
             FROM unnest($1::text[], $2::text[]) AS v(id, reason)
            WHERE t.id = v.id AND t.automated = false`,
          plan.events.toFlag.map((x) => x.id),
          plan.events.toFlag.map((x) => x.reason),
        );
        expectRows('rows touched by the EmailTrackingEvent update', n, ne);
      }
      if (nb) {
        const n = await tx.$executeRawUnsafe(`UPDATE "RecruiterBlast" SET "opensEstimated" = true WHERE id = ANY($1::text[]) AND "opensEstimated" = false`, plan.blasts.toFlag.map((x) => x.id));
        expectRows('rows touched by the RecruiterBlast update', n, nb);
      }

      // The new state must be exactly what the plan said.
      const after = await buildPlan(tx, opts);
      expectRows('events still to flag after the update', after.events.toFlag.length, 0);
      expectRows('sends still to mark after the update', after.blasts.toFlag.length, 0);
      expectRows('human open events after the update', after.events.before.humanOpenEvents, plan.events.after.humanOpenEvents);

      // Audit trail: one row per organisation and kind, so Admin -> Audit shows what happened and when.
      const auditIds: string[] = [];
      if (!args.flags['no-audit']) {
        const byOrg = new Map<string, { events: number; reasons: Record<string, number> }>();
        for (const f of plan.events.toFlag) {
          const o = byOrg.get(f.org) ?? { events: 0, reasons: {} };
          o.events++; o.reasons[f.reason] = (o.reasons[f.reason] ?? 0) + 1;
          byOrg.set(f.org, o);
        }
        for (const [org, o] of byOrg) {
          auditIds.push(await insertAudit(tx, { organizationId: org, action: 'DATA_CORRECTION_SCANNER_BACKFILL', targetType: 'EmailTrackingEvent', metadata: { item: '1.11', flagged: o.events, reasons: o.reasons, rule: 'lib/email/botDetect.ts', backup: dir.split(/[\\/]/).pop() } }));
        }
        const blastOrgs = new Map<string, number>();
        for (const b of plan.blasts.toFlag) blastOrgs.set(b.org, (blastOrgs.get(b.org) ?? 0) + 1);
        for (const [org, n] of blastOrgs) {
          auditIds.push(await insertAudit(tx, { organizationId: org, action: 'DATA_CORRECTION_RECRUITER_OPENS_ESTIMATED', targetType: 'RecruiterBlast', metadata: { item: '1.11', sends: n, cutoffUtc: opts.cutoff, backup: dir.split(/[\\/]/).pop() } }));
        }
      }
      return { events: ne, blasts: nb, auditIds, planHash: plan.planHash };
    });
    writeJson(dir, 'applied.json', { appliedAtUtc: new Date().toISOString(), scriptVersion: SCRIPT_VERSION, ...result });
    console.log(result.events + result.blasts === 0 ? 'Nothing to do: already up to date.' : `APPLIED in one transaction: ${fmt(result.events)} events flagged, ${fmt(result.blasts)} sends marked estimated, ${result.auditIds.length} audit rows.`);
  } finally {
    await prisma.$disconnect();
  }
}

export async function rollback(args: Args): Promise<void> {
  const target = resolveTarget(args);
  requireConfirm(args, target);
  const dir = strFlag(args, 'backup');
  if (!dir) throw new GuardError('rollback needs --backup=<the folder apply used>.');
  const bk = loadBackup(dir, '1.11');
  checkSameDatabase(bk.manifest, target);
  const applied = readJson<{ events: number; blasts: number; auditIds: string[] }>(dir, 'applied.json');
  if (!applied) throw new GuardError('applied.json is missing: apply never completed on this backup, so there is nothing to roll back.');
  if (readJson(dir, 'rolled-back.json')) { console.log('Already rolled back (rolled-back.json exists). Nothing to do.'); return; }
  const force = args.flags.force === true;
  const flagged = bk.lines('events-to-flag').map((l) => JSON.parse(l) as FlagEvent);
  const before = bk.lines('EmailTrackingEvent').map((l) => JSON.parse(l) as { id: string; automated: boolean; automatedReason: string | null });
  const blastIds = bk.lines('blasts-to-flag').map((l) => (JSON.parse(l) as { id: string }).id);
  expectRows('backup rows vs plan (events)', before.length, flagged.length);
  const prisma = connect(target);
  try {
    await writeTx(prisma, async (tx) => {
      if ((await currentDatabase(tx)) !== target.database) throw new GuardError('Connected to a different database than --confirm names.');
      if (flagged.length) {
        // Put back only the two columns apply changed, and only on rows still in the state apply left them in
        // (someone else changing them since is a conflict to look at, unless --force).
        const reasonById = new Map(flagged.map((f) => [f.id, f.reason]));
        const ids = before.map((b) => b.id);
        const n = await tx.$executeRawUnsafe(
          `UPDATE "EmailTrackingEvent" t SET automated = v.automated, "automatedReason" = v.old_reason
             FROM unnest($1::text[], $2::boolean[], $3::text[], $4::text[]) AS v(id, automated, old_reason, new_reason)
            WHERE t.id = v.id ${force ? '' : 'AND t.automated = true AND t."automatedReason" IS NOT DISTINCT FROM v.new_reason'}`,
          ids,
          before.map((b) => b.automated),
          before.map((b) => b.automatedReason),
          ids.map((id) => reasonById.get(id) ?? null),
        );
        expectRows('rows restored in EmailTrackingEvent (only rows still in the state apply left them in)', n, before.length);
      }
      if (blastIds.length) {
        const n = await tx.$executeRawUnsafe(`UPDATE "RecruiterBlast" SET "opensEstimated" = false WHERE id = ANY($1::text[]) ${force ? '' : 'AND "opensEstimated" = true'}`, blastIds);
        expectRows('rows restored in RecruiterBlast', n, blastIds.length);
      }
      if (applied.auditIds.length) {
        const n = await tx.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE id = ANY($1::text[])`, applied.auditIds);
        expectRows('audit rows deleted', n, applied.auditIds.length);
      }
    });
    writeJson(dir, 'rolled-back.json', { rolledBackAtUtc: new Date().toISOString(), events: before.length, blasts: blastIds.length, auditRowsRemoved: applied.auditIds.length });
    console.log(`ROLLED BACK in one transaction: ${fmt(before.length)} events restored, ${fmt(blastIds.length)} sends un-marked, ${applied.auditIds.length} audit rows removed.`);
  } finally {
    await prisma.$disconnect();
  }
}
