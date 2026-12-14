/**
 * Rehearses both data corrections end to end on a SCRATCH database with synthetic data shaped like production:
 * dry-run writes nothing, backup, every guard aborts without writing, apply changes exactly what the dry-run said,
 * independent SQL agrees, a second apply refuses, rollback restores every table to the byte, idempotent re-run.
 *
 *   $env:DC_SCRATCH_DATABASE_URL = 'postgresql://scratch@127.0.0.1:5513/mf_dc'
 *   npx tsx scripts/data-corrections/verify-scratch.ts [--shape-file=<grouped events json>] [--expect-flag=2520]
 *
 * Refuses to run on anything but 127.0.0.1 / localhost, a port other than 5432/5433, and a database named mf_dc*.
 * The schema must already be there (npx prisma db push --skip-generate, with the additive migration in place).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { GuardError, parseArgs, strFlag, type Args } from './common';
import { run } from './run';
import * as scanner from './scanner-backfill';
import * as signed from './restore-signed';
import { DEFAULT_EVENT_SHAPE, PROD_BLAST_KINDS, assertScratch, fingerprint, resetScratch, seedEvents, seedParents, seedRecruiter, seedSigning, type EventShape } from './scratch-seed';

export interface Check { name: string; ok: boolean; detail?: string }

class Recorder {
  checks: Check[] = [];
  ok(name: string, cond: boolean, detail?: string): boolean {
    this.checks.push({ name, ok: cond, detail: cond ? undefined : detail });
    return cond;
  }
  eq<T>(name: string, got: T, want: T): boolean {
    return this.ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);
  }
}

async function cap<T>(fn: () => Promise<T>): Promise<{ out: string; res?: T; err?: unknown }> {
  const orig = console.log;
  const r: { out: string; res?: T; err?: unknown } = { out: '' };
  console.log = (...a: unknown[]) => { r.out += `${a.join(' ')}\n`; };
  try { r.res = await fn(); } catch (e) { r.err = e; } finally { console.log = orig; }
  return r;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface Options { shape?: EventShape[]; expectFlagOpen?: number; log?: (s: string) => void }

export async function runScenarios(url: string, opts: Options = {}): Promise<Check[]> {
  assertScratch(url);
  process.env.DC_DATABASE_URL = url;
  const dbName = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  const p = new PrismaClient({ datasources: { db: { url } }, log: ['error'] });
  const R = new Recorder();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-verify-'));
  const A = (...words: string[]): string[] => words;
  const confirm = `--confirm=${dbName}`;
  const guard = async (name: string, argv: string[], includes: string, before: () => Promise<Record<string, string>>) => {
    const f0 = await before();
    const r = await cap(() => run(argv));
    R.ok(`${name}: stops with a guard message containing "${includes}"`, r.err instanceof GuardError && msg(r.err).includes(includes), `got ${r.err ? msg(r.err) : 'no error'}`);
    R.eq(`${name}: database unchanged`, await before(), f0);
  };
  const log = opts.log ?? (() => {});

  try {
    // ═══════════════════════ 1.11  scanner back-fill ═══════════════════════
    {
      await resetScratch(p);
      await seedParents(p);
      const shape = opts.shape ?? DEFAULT_EVENT_SHAPE;
      const ev = await seedEvents(p, shape);
      const rb = await seedRecruiter(p, PROD_BLAST_KINDS);
      const fp = () => fingerprint(p);
      const F0 = await fp();
      const expectFlagOpen = opts.expectFlagOpen ?? ev.expect.flagOpen;
      const openFlaggedBefore = ((await p.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int n FROM "EmailTrackingEvent" WHERE type = 'OPEN' AND automated`))[0]!).n;

      // dry-run
      const dry = await cap(() => run(A('1.11', 'dry-run')));
      R.ok('1.11 dry-run: runs', !dry.err, msg(dry.err));
      log(dry.out);
      R.ok('1.11 dry-run: says nothing is written', dry.out.includes('Nothing is written'));
      R.eq('1.11 dry-run: database unchanged', await fp(), F0);
      const plan = await readPlan(p, args());
      R.eq('1.11 plan: OPEN events to flag', plan.events.toFlag.length, expectFlagOpen);
      R.eq('1.11 plan: Recruiter sends to mark', plan.blasts.toFlag.length, rb.expectFlag);
      R.eq('1.11 plan: straddling sends', plan.blasts.straddling, rb.expectStraddling);
      R.eq('1.11 plan: pre-only / post-only sends', [plan.blasts.preOnly, plan.blasts.postOnly], [PROD_BLAST_KINDS.preOnly, PROD_BLAST_KINDS.postOnly]);
      if (!opts.shape) {
        R.eq('1.11 plan: already flagged kept', plan.events.alreadyFlagged, ev.expect.already);
        R.eq('1.11 plan: clicks the rule would flag are reported, not applied', plan.events.clickWouldFlagNotApplied, 5);
        R.ok('1.11 plan: before/after never goes up', plan.events.after.humanOpenEvents <= plan.events.before.humanOpenEvents);
      }
      R.eq('1.11 plan: people-opens drop by exactly the flagged number', plan.events.before.humanOpenEvents - plan.events.after.humanOpenEvents, expectFlagOpen);
      const ro = await cap(async () => {
        const t = new PrismaClient({ datasources: { db: { url } }, log: [] });
        try { await t.$transaction(async (tx) => { await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY'); await tx.$executeRawUnsafe(`UPDATE "EmailTrackingEvent" SET automated = true`); }); } finally { await t.$disconnect(); }
      });
      R.ok('1.11 read-only transaction: the database itself refuses a write', msg(ro.err).toLowerCase().includes('read-only'), msg(ro.err));

      // backup
      const bk = path.join(tmp, 'bk-1-11');
      const b = await cap(() => run(A('1.11', 'backup', `--out=${bk}`)));
      R.ok('1.11 backup: runs', !b.err, msg(b.err));
      R.eq('1.11 backup: database unchanged', await fp(), F0);
      const manifest = JSON.parse(fs.readFileSync(path.join(bk, 'manifest.json'), 'utf8')) as { counts: { events: number; blasts: number }; files: Record<string, { rows: number }> };
      R.eq('1.11 backup: rows saved', [manifest.files.EmailTrackingEvent!.rows, manifest.files.RecruiterBlast!.rows], [expectFlagOpen, rb.expectFlag]);
      const again = await cap(() => run(A('1.11', 'backup', `--out=${bk}`)));
      R.ok('1.11 backup: refuses to overwrite a folder', again.err instanceof GuardError);

      // guards: nothing may be written
      await guard('1.11 apply without --confirm', A('1.11', 'apply', `--backup=${bk}`), '--confirm', fp);
      await guard('1.11 apply with the wrong --confirm', A('1.11', 'apply', `--backup=${bk}`, '--confirm=mailflow'), '--confirm', fp);
      await guard('1.11 apply without a backup', A('1.11', 'apply', confirm), '--backup', fp);
      await guard('1.11 apply with --expect-events wrong', A('1.11', 'apply', `--backup=${bk}`, confirm, `--expect-events=${expectFlagOpen + 1}`), 'Row-count guard', fp);
      await guard('1.11 apply with --expect-blasts wrong', A('1.11', 'apply', `--backup=${bk}`, confirm, `--expect-blasts=${rb.expectFlag - 1}`), 'Row-count guard', fp);
      // a tampered backup file
      const bad = path.join(tmp, 'bk-1-11-tampered');
      fs.cpSync(bk, bad, { recursive: true });
      fs.appendFileSync(path.join(bad, 'EmailTrackingEvent.ndjson.gz'), Buffer.from([1]));
      await guard('1.11 apply with a tampered backup', A('1.11', 'apply', `--backup=${bad}`, confirm), 'checksum', fp);
      // data moved since the backup: one more scanner hit arrives
      await p.$executeRawUnsafe(`INSERT INTO "EmailTrackingEvent" (id, "campaignId", "emailJobId", email, type, "userAgent", automated, "createdAt") SELECT 'dc_late_evt', 'dc_camp1', 'dc_job_1', 'recipient1@example.com', 'OPEN', 'Mozilla/5.0', false, now()`);
      const F1 = await fp();
      await guard('1.11 apply when the data changed after the backup', A('1.11', 'apply', `--backup=${bk}`, confirm), 'data changed since the backup', fp);
      await p.$executeRawUnsafe(`DELETE FROM "EmailTrackingEvent" WHERE id = 'dc_late_evt'`);
      R.eq('1.11 (test row removed again)', await fp(), F0);
      void F1;

      // mid-write failures roll everything back
      await p.$executeRawUnsafe(`CREATE FUNCTION dc_skip_one() RETURNS trigger AS $$ BEGIN IF OLD.id = (SELECT min(id) FROM "EmailTrackingEvent" WHERE NOT automated AND "userAgent" = 'Mozilla/5.0') THEN RETURN NULL; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
      await p.$executeRawUnsafe(`CREATE TRIGGER dc_skip_one BEFORE UPDATE ON "EmailTrackingEvent" FOR EACH ROW EXECUTE FUNCTION dc_skip_one()`);
      await guard('1.11 apply when one row silently refuses the update (row-count guard)', A('1.11', 'apply', `--backup=${bk}`, confirm), 'Row-count guard', fp);
      await p.$executeRawUnsafe(`DROP TRIGGER dc_skip_one ON "EmailTrackingEvent"`);
      await p.$executeRawUnsafe(`DROP FUNCTION dc_skip_one()`);
      await p.$executeRawUnsafe(`CREATE FUNCTION dc_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'dc test failure'; END $$ LANGUAGE plpgsql`);
      await p.$executeRawUnsafe(`CREATE TRIGGER dc_fail BEFORE UPDATE ON "RecruiterBlast" FOR EACH ROW EXECUTE FUNCTION dc_fail()`);
      const midFail = await cap(() => run(A('1.11', 'apply', `--backup=${bk}`, confirm)));
      R.ok('1.11 apply when the second table fails: error reported', !!midFail.err);
      R.eq('1.11 apply when the second table fails: the first update is rolled back too', await fp(), F0);
      await p.$executeRawUnsafe(`DROP TRIGGER dc_fail ON "RecruiterBlast"`);
      await p.$executeRawUnsafe(`DROP FUNCTION dc_fail()`);

      // the real apply
      const ap = await cap(() => run(A('1.11', 'apply', `--backup=${bk}`, confirm, `--expect-events=${expectFlagOpen}`, `--expect-blasts=${rb.expectFlag}`)));
      R.ok('1.11 apply: runs', !ap.err, msg(ap.err));
      log(ap.out);
      // independent SQL oracle
      const q = async <T>(sql: string) => (await p.$queryRawUnsafe<T[]>(sql))[0]!;
      const flaggedNow = await q<{ n: number }>(`SELECT count(*)::int n FROM "EmailTrackingEvent" WHERE type = 'OPEN' AND automated`);
      R.eq('1.11 apply: OPEN events flagged now = flagged before + plan', flaggedNow.n, openFlaggedBefore + expectFlagOpen);
      const peopleNow = await q<{ n: number }>(`SELECT count(*)::int n FROM "EmailTrackingEvent" WHERE type = 'OPEN' AND NOT automated`);
      R.eq('1.11 apply: OPEN events left as people', peopleNow.n, plan.events.after.humanOpenEvents);
      R.eq('1.11 apply: clicks untouched', (await q<{ n: number }>(`SELECT count(*)::int n FROM "EmailTrackingEvent" WHERE type = 'CLICK' AND automated`)).n, 0);
      R.eq('1.11 apply: every flagged row got a reason', (await q<{ n: number }>(`SELECT count(*)::int n FROM "EmailTrackingEvent" WHERE automated AND "automatedReason" IS NULL`)).n, 0);
      R.eq('1.11 apply: sends marked = sends with a pre-cut-off open (independent SQL)', (await q<{ n: number }>(`SELECT count(*)::int n FROM "RecruiterBlast" WHERE "opensEstimated"`)).n, rb.expectFlag);
      R.eq('1.11 apply: no send marked wrongly (independent SQL)', (await q<{ n: number }>(
        `SELECT count(*)::int n FROM "RecruiterBlast" b WHERE b."opensEstimated" <> EXISTS (SELECT 1 FROM "RecruiterBlastGroup" g WHERE g."blastId" = b.id AND g."openCount" > 0 AND (g."firstOpenedAt" IS NULL OR g."firstOpenedAt" < timestamp '2026-12-04 10:09:28.448'))`)).n, 0);
      const F2 = await fp();
      R.eq('1.11 apply: Recruiter counters (groups) and jobs untouched', [F2.RecruiterBlastGroup, F2.EmailJob], [F0.RecruiterBlastGroup, F0.EmailJob]);
      R.eq('1.11 apply: audit rows written (one per kind)', (await q<{ n: number }>(`SELECT count(*)::int n FROM "AuditLog" WHERE action LIKE 'DATA_CORRECTION_%'`)).n, 2);
      const again2 = await cap(() => run(A('1.11', 'apply', `--backup=${bk}`, confirm)));
      R.ok('1.11 second apply on the same backup: refuses', again2.err instanceof GuardError && msg(again2.err).includes('already applied'), msg(again2.err));
      // idempotent: nothing left, a fresh backup and apply find nothing to do
      const dry2 = await readPlan(p, args());
      R.eq('1.11 re-run: events still to flag', dry2.events.toFlag.length, 0);
      R.eq('1.11 re-run: sends still to mark', dry2.blasts.toFlag.length, 0);
      R.eq('1.11 re-run: sends already marked', dry2.blasts.alreadyEstimated, rb.expectFlag);
      const bk2 = path.join(tmp, 'bk-1-11-second');
      await cap(() => run(A('1.11', 'backup', `--out=${bk2}`)));
      const ap2 = await cap(() => run(A('1.11', 'apply', `--backup=${bk2}`, confirm)));
      R.ok('1.11 re-run apply: nothing to do, no error', !ap2.err && ap2.out.includes('Nothing to do'), msg(ap2.err) + ap2.out);
      R.eq('1.11 re-run apply: database unchanged', await fp(), F2);

      // rollback
      await guard('1.11 rollback without --confirm', A('1.11', 'rollback', `--backup=${bk}`), '--confirm', fp);
      const rb1 = await cap(() => run(A('1.11', 'rollback', `--backup=${bk}`, confirm)));
      R.ok('1.11 rollback: runs', !rb1.err, msg(rb1.err));
      R.eq('1.11 rollback: every table is byte-identical to before (audit rows gone too)', await fp(), F0);
      const rb2 = await cap(() => run(A('1.11', 'rollback', `--backup=${bk}`, confirm)));
      R.ok('1.11 second rollback: says already done', !rb2.err && rb2.out.includes('Already rolled back'), msg(rb2.err) + rb2.out);

      // conflict: apply again (new backup), someone changes a flagged event, rollback refuses unless --force
      const bk3 = path.join(tmp, 'bk-1-11-third');
      await cap(() => run(A('1.11', 'backup', `--out=${bk3}`)));
      const F3 = await fp();
      await cap(() => run(A('1.11', 'apply', `--backup=${bk3}`, confirm)));
      const F4 = await fp();
      R.ok('1.11 apply again after rollback: changes data', JSON.stringify(F4) !== JSON.stringify(F3));
      await p.$executeRawUnsafe(`UPDATE "EmailTrackingEvent" SET "automatedReason" = 'edited by someone' WHERE id = (SELECT min(id) FROM "EmailTrackingEvent" WHERE "userAgent" = 'Mozilla/5.0' AND "automatedReason" LIKE 'Apple%')`);
      const F5 = await fp();
      await guard('1.11 rollback when a flagged row was changed by someone else', A('1.11', 'rollback', `--backup=${bk3}`, confirm), 'Row-count guard', fp);
      R.eq('1.11 (conflict left the database as it was)', await fp(), F5);
      const forced = await cap(() => run(A('1.11', 'rollback', `--backup=${bk3}`, confirm, '--force')));
      R.ok('1.11 rollback --force: runs', !forced.err, msg(forced.err));
      R.eq('1.11 rollback --force: back to the original', await fp(), F0);
    }

    // ═══════════════════════ 1.11 before the migration is deployed (production today) ═══════════════════════
    {
      await resetScratch(p);
      await seedParents(p);
      await seedEvents(p, DEFAULT_EVENT_SHAPE);
      const rb = await seedRecruiter(p, PROD_BLAST_KINDS);
      const bkPre = path.join(tmp, 'bk-premigration');
      await cap(() => run(A('1.11', 'backup', `--out=${bkPre}`))); // taken while the column exists, so apply reaches its own column check
      await p.$executeRawUnsafe(`ALTER TABLE "RecruiterBlast" DROP COLUMN "opensEstimated"`);
      try {
        const fp = () => fingerprint(p, ['EmailTrackingEvent', 'RecruiterBlast', 'RecruiterBlastGroup', 'AuditLog']);
        const F0 = await fp();
        const d = await cap(() => scanner.dryRun(args()));
        R.ok('1.11 without the column: dry-run still works', !d.err, msg(d.err));
        R.eq('1.11 without the column: reported as missing', d.res?.columnPresent, false);
        R.ok('1.11 without the column: the report says so', d.out.includes('MISSING'));
        R.eq('1.11 without the column: sends it would mark', d.res?.blasts.toFlag.length, rb.expectFlag);
        await guard('1.11 without the column: backup', A('1.11', 'backup', `--out=${path.join(tmp, 'bk-nocol')}`), 'opensEstimated is missing', fp);
        await guard('1.11 without the column: apply', A('1.11', 'apply', `--backup=${bkPre}`, confirm), 'opensEstimated is missing', fp);
        R.eq('1.11 without the column: nothing written', await fp(), F0);
      } finally {
        await p.$executeRawUnsafe(`ALTER TABLE "RecruiterBlast" ADD COLUMN "opensEstimated" BOOLEAN NOT NULL DEFAULT false`);
      }
    }

    // ═══════════════════════ 1.12  restore the signed request ═══════════════════════
    for (const scenario of ['prod', 'linked', 'two'] as const) {
      await resetScratch(p);
      await seedParents(p);
      const sd = await seedSigning(p, scenario === 'prod' ? {} : scenario === 'linked' ? { linkedDataRow: true, decoy: true } : { second: true });
      const label = `1.12 ${scenario}`;
      const fp = () => fingerprint(p);
      const F0 = await fp();
      const appUrl = '--app-url=http://localhost:3100';
      const q = async <T>(sql: string) => (await p.$queryRawUnsafe<T[]>(sql))[0]!;
      const common = scenario === 'linked' ? [appUrl] : [];

      if (scenario === 'linked') {
        const noUrl = await cap(() => run(A('1.12', 'dry-run')));
        R.ok(`${label} dry-run without --app-url: asks for it`, noUrl.err instanceof GuardError && msg(noUrl.err).includes('--app-url'), msg(noUrl.err));
      }
      const dry = await cap(() => run(A('1.12', 'dry-run', ...common)));
      R.ok(`${label} dry-run: runs`, !dry.err, msg(dry.err));
      log(dry.out);
      R.eq(`${label} dry-run: database unchanged`, await fp(), F0);
      const plan = await cap(() => signedPlan(p, scenario === 'linked' ? 'http://localhost:3100' : null));
      const pl = plan.res!;
      R.eq(`${label} plan: restorable rows`, pl.restorable.map((c) => c.id).sort(), scenario === 'two' ? ['dc_req_corrupted', 'dc_req_corrupted2'] : ['dc_req_corrupted']);
      R.eq(`${label} plan: SIGNED rows before -> after`, [pl.counts.signedRows, pl.after.signedRows], scenario === 'two' ? [10, 12] : [10, 11]);
      if (scenario === 'prod') {
        R.eq('1.12 prod plan: 16 rows, status mix as production', Object.entries(pl.counts.byStatus).sort(), Object.entries({ DRAFT: 1, EXPIRED: 3, SIGNED: 10, VOIDED: 2 }).sort());
        R.eq('1.12 prod plan: signed audit events = signed rows after (11 = 11)', [pl.counts.signedAuditEvents, pl.after.signedRows], [11, 11]);
        R.eq('1.12 prod plan: no Data row to re-sync', pl.data.length, 0);
        R.ok('1.12 prod plan: group and batch consistent', pl.context.every((c) => c.consistent));
      }
      if (scenario === 'linked') {
        R.eq('1.12 linked plan: decoy (signedAt but no audit event) is listed, not restorable', pl.candidates.find((c) => c.id === sd.decoyId)?.restorable, false);
        R.eq('1.12 linked plan: Data row changes', pl.data[0]!.changes.map((c) => c.key).sort(), ['signed_at', 'signed_document_url', 'signing_status']);
      }

      const bk = path.join(tmp, `bk-1-12-${scenario}`);
      const b = await cap(() => run(A('1.12', 'backup', `--out=${bk}`, ...common)));
      R.ok(`${label} backup: runs`, !b.err, msg(b.err));
      R.eq(`${label} backup: database unchanged`, await fp(), F0);

      await guard(`${label} apply without --confirm`, A('1.12', 'apply', `--backup=${bk}`, ...common), '--confirm', fp);
      if (scenario === 'two') {
        await guard(`${label} apply restores 2 rows but 1 was expected`, A('1.12', 'apply', `--backup=${bk}`, confirm), 'Row-count guard', fp);
        // restore only the named one
        const only = path.join(tmp, 'bk-1-12-two-only');
        await cap(() => run(A('1.12', 'backup', `--out=${only}`, '--id=dc_req_corrupted')));
        const ap = await cap(() => run(A('1.12', 'apply', `--backup=${only}`, confirm)));
        R.ok(`${label} apply --id: runs`, !ap.err, msg(ap.err));
        R.eq(`${label} apply --id: only the named request restored`, (await q<{ s: string }>(`SELECT status::text s FROM "SigningRequest" WHERE id = 'dc_req_corrupted2'`)).s, 'EXPIRED');
        R.eq(`${label} apply --id: the named one is SIGNED`, (await q<{ s: string }>(`SELECT status::text s FROM "SigningRequest" WHERE id = 'dc_req_corrupted'`)).s, 'SIGNED');
        const rbk = await cap(() => run(A('1.12', 'rollback', `--backup=${only}`, confirm)));
        R.ok(`${label} rollback: runs`, !rbk.err, msg(rbk.err));
        R.eq(`${label} rollback: byte-identical`, await fp(), F0);
        continue;
      }
      await guard(`${label} apply with --expect-rows=2`, A('1.12', 'apply', `--backup=${bk}`, confirm, '--expect-rows=2'), 'Row-count guard', fp);
      // failure after the update rolls it back
      await p.$executeRawUnsafe(`CREATE FUNCTION dc_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'dc test failure'; END $$ LANGUAGE plpgsql`);
      await p.$executeRawUnsafe(`CREATE TRIGGER dc_fail BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION dc_fail()`);
      const mid = await cap(() => run(A('1.12', 'apply', `--backup=${bk}`, confirm)));
      R.ok(`${label} apply when the audit insert fails: error reported`, !!mid.err);
      R.eq(`${label} apply when the audit insert fails: the status update is rolled back`, await fp(), F0);
      await p.$executeRawUnsafe(`DROP TRIGGER dc_fail ON "AuditLog"`);
      await p.$executeRawUnsafe(`DROP FUNCTION dc_fail()`);

      const blobBefore = await q<{ h: string }>(`SELECT md5("signedAt"::text || "signatureImage" || "signedPdfData" || "token" || "fieldValues"::text) h FROM "SigningRequest" WHERE id = 'dc_req_corrupted'`);
      const ap = await cap(() => run(A('1.12', 'apply', `--backup=${bk}`, confirm, ...common)));
      R.ok(`${label} apply: runs`, !ap.err, msg(ap.err));
      log(ap.out);
      R.eq(`${label} apply: the request is SIGNED`, (await q<{ s: string }>(`SELECT status::text s FROM "SigningRequest" WHERE id = 'dc_req_corrupted'`)).s, 'SIGNED');
      R.eq(`${label} apply: signature, PDF, signedAt, token untouched`, (await q<{ h: string }>(`SELECT md5("signedAt"::text || "signatureImage" || "signedPdfData" || "token" || "fieldValues"::text) h FROM "SigningRequest" WHERE id = 'dc_req_corrupted'`)).h, blobBefore.h);
      // P0-ADM-04 oracle
      const o = await q<{ signed: number; events: number }>(`SELECT (SELECT count(*)::int FROM "SigningRequest" WHERE status = 'SIGNED') signed, (SELECT count(*)::int FROM "AuditLog" WHERE action = 'SIGNING_REQUEST_SIGNED') events`);
      R.eq(`${label} apply: SIGNED rows = SIGNING_REQUEST_SIGNED audit events (P0-ADM-04)`, [o.signed, o.events], [11, 11]);
      R.eq(`${label} apply: every other signing row untouched`, (await q<{ n: number }>(`SELECT count(*)::int n FROM "SigningRequest" WHERE id <> 'dc_req_corrupted' AND "updatedAt" > timestamp '2026-10-06'`)).n, 0);
      R.eq(`${label} apply: group and batch untouched`, [(await fp()).SigningGroup, (await fp()).SigningBatch], [F0.SigningGroup, F0.SigningBatch]);
      if (scenario === 'linked') {
        const rec = await q<{ data: Record<string, unknown> }>(`SELECT data FROM "Record" WHERE id = 'dc_rec_signed1'`);
        R.eq(`${label} apply: Data row signing_status`, rec.data.signing_status, 'Signed');
        R.eq(`${label} apply: Data row signed_at`, rec.data.signed_at, '2026-09-24T08:12:00.000Z');
        R.eq(`${label} apply: Data row link`, rec.data.signed_document_url, 'http://localhost:3100/api/sign/dc_tok_dc_req_corrupted/download?format=pdf');
        R.eq(`${label} apply: Data row other columns kept`, rec.data['Student name'], 'Scratch Student');
        R.eq(`${label} apply: change history rows`, (await q<{ n: number }>(`SELECT count(*)::int n FROM "RecordChangeHistory" WHERE "recordId" = 'dc_rec_signed1'`)).n, 3);
        R.eq(`${label} apply: decoy still EXPIRED`, (await q<{ s: string }>(`SELECT status::text s FROM "SigningRequest" WHERE id = 'dc_req_decoy'`)).s, 'EXPIRED');
      }
      R.eq(`${label} apply: audit row`, (await q<{ n: number }>(`SELECT count(*)::int n FROM "AuditLog" WHERE action = 'DATA_CORRECTION_SIGNING_RESTORED' AND "targetId" = 'dc_req_corrupted'`)).n, 1);
      const again = await cap(() => run(A('1.12', 'apply', `--backup=${bk}`, confirm, ...common)));
      R.ok(`${label} second apply: refuses`, again.err instanceof GuardError && msg(again.err).includes('already applied'), msg(again.err));
      const dry2 = await signedPlan(p, scenario === 'linked' ? 'http://localhost:3100' : null);
      R.eq(`${label} re-run: nothing restorable left`, dry2.restorable.length, 0);
      const bk2 = path.join(tmp, `bk-1-12-${scenario}-second`);
      await cap(() => run(A('1.12', 'backup', `--out=${bk2}`, ...common)));
      const F2 = await fp();
      const ap2 = await cap(() => run(A('1.12', 'apply', `--backup=${bk2}`, confirm, '--expect-rows=0', ...common)));
      R.ok(`${label} re-run apply: nothing to do`, !ap2.err && ap2.out.includes('Nothing to do'), msg(ap2.err) + ap2.out);
      R.eq(`${label} re-run apply: database unchanged`, await fp(), F2);

      const rbk = await cap(() => run(A('1.12', 'rollback', `--backup=${bk}`, confirm)));
      R.ok(`${label} rollback: runs`, !rbk.err, msg(rbk.err));
      R.eq(`${label} rollback: every table byte-identical to before`, await fp(), F0);
      const rb2 = await cap(() => run(A('1.12', 'rollback', `--backup=${bk}`, confirm)));
      R.ok(`${label} second rollback: says already done`, !rb2.err && rb2.out.includes('Already rolled back'), msg(rb2.err) + rb2.out);
    }
  } finally {
    await p.$disconnect();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return R.checks;

}

const args = (): Args => parseArgs([]);

async function readPlan(_p: PrismaClient, a: Args): Promise<scanner.Plan> {
  return cap(() => scanner.dryRun(a)).then((r) => { if (r.err) throw r.err; return r.res!; });
}

async function signedPlan(_p: PrismaClient, appUrl: string | null): Promise<signed.Plan> {
  const argv = appUrl ? [`--app-url=${appUrl}`] : [];
  const r = await cap(() => signed.dryRun(parseArgs(argv)));
  if (r.err) throw r.err;
  return r.res!;
}

// ───────────────────────────── command line ─────────────────────────────
if (process.argv[1] && /verify-scratch\.ts$/.test(process.argv[1])) {
  (async () => {
    const args = parseArgs(process.argv.slice(2));
    const url = process.env.DC_SCRATCH_DATABASE_URL;
    if (!url) throw new Error('Set DC_SCRATCH_DATABASE_URL (a scratch database on 127.0.0.1, named mf_dc*).');
    const shapeFile = strFlag(args, 'shape-file');
    const shape = shapeFile ? (JSON.parse(fs.readFileSync(shapeFile, 'utf8')) as EventShape[]) : undefined;
    const expectFlag = strFlag(args, 'expect-flag');
    if (shape && !expectFlag) throw new Error('--shape-file needs --expect-flag=<number of OPEN events the rule should flag>.');
    const checks = await runScenarios(url, { shape, expectFlagOpen: expectFlag ? Number(expectFlag) : undefined, log: args.flags.verbose ? (s) => console.log(s) : undefined });
    const failed = checks.filter((c) => !c.ok);
    for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : `\n        ${c.detail}`}`);
    console.log(`\n${checks.length - failed.length} of ${checks.length} checks passed${failed.length ? `, ${failed.length} FAILED` : ''}.`);
    process.exit(failed.length ? 1 : 0);
  })().catch((e) => { console.error(e); process.exit(1); });
}
