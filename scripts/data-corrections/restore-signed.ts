/**
 * 1.12  Put a signed document back to SIGNED (dashboard audit ADM-04).
 *
 * GET /api/sign/[token] used to flip any request whose link was opened after its expiry date to EXPIRED, even a
 * SIGNED one (app/api/sign/[token]/route.ts, fixed separately by package A). On production one request was hit:
 * status EXPIRED, but signedAt, the signature, the signed PDF and a SIGNING_REQUEST_SIGNED audit event all exist.
 *
 * The row is found by evidence, not by a hard-coded id: status EXPIRED + signedAt set + a signature + a signed PDF +
 * a SIGNING_REQUEST_SIGNED audit event for that request. Only the status (and updatedAt) change, back to SIGNED.
 *
 * "Re-sync its Data row": a request sent from a Data sheet carries __recordId/__datasetId, and the app mirrors the
 * signing status into that row (lib/signing/writeback.ts). If the request has such a link, the same six columns are
 * written here, with change-history rows, and WITHOUT triggering automations (a "Signed" automation firing weeks
 * later would send mail about an old signature). If it has no link (as on production), there is nothing to re-sync.
 *
 * Commands (all through run.ts, see README.md):  dry-run | backup | apply | rollback
 */
import {
  GuardError, checkSameDatabase, connect, currentDatabase, dumpRows, expectRows, fmt, insertAudit, intFlag, loadBackup, newId,
  readJson, readOnly, requireConfirm, resolveTarget, sha256, strFlag, writeBackup, writeJson, writeTx, SCRIPT_VERSION,
  type Args, type Tx,
} from './common';

export const SIGNING_KEYS = ['signing_status', 'signing_document', 'signing_sent_at', 'signed_at', 'signed_document_url', 'days_waiting_to_sign'] as const;

export interface Candidate {
  id: string;
  workspaceId: string;
  org: string;
  groupId: string | null;
  batchId: string | null;
  signerOrder: number;
  signedAt: string;
  updatedAt: string;
  hasSignature: boolean;
  hasPdf: boolean;
  signedEventId: string | null;
  recordId: string | null;
  datasetId: string | null;
  restorable: boolean;
  missing: string[];
}

export interface DataPlan {
  requestId: string;
  recordId: string;
  datasetId: string;
  found: boolean;
  /** Only the keys whose value changes, with old and new. */
  changes: { key: string; old: unknown; next: unknown }[];
}

export interface Plan {
  candidates: Candidate[];
  restorable: Candidate[];
  counts: { total: number; byStatus: Record<string, number>; signedRows: number; signedAuditEvents: number };
  after: { signedRows: number; expiredRows: number };
  context: { requestId: string; groupStatus: string | null; groupSigned: number | null; groupTotal: number | null; membersAfter: string[]; batchSignedCount: number | null; batchSignedRowsAfter: number | null; consistent: boolean }[];
  data: DataPlan[];
  planHash: string;
}

// ── copy of documentState() from lib/signing/writeback.ts (that module drags in the whole app at import).
// tests/data-corrections/restore-signed.test.ts proves the two give the same answer.
type Member = { status: string; signerOrder: number; sentAt: Date | null; signedAt: Date | null; token: string };
export function documentState(members: Member[], groupStatus: string | null, now: Date = new Date()) {
  const sorted = [...members].sort((a, b) => a.signerOrder - b.signerOrder);
  const lead = sorted[0]!;
  const signed = sorted.filter((m) => m.status === 'SIGNED');
  const total = sorted.length;
  const allSigned = total > 0 && signed.length === total;
  const sentAt = sorted.map((m) => m.sentAt).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
  let status: string;
  if (groupStatus === 'VOIDED' || sorted.every((m) => m.status === 'VOIDED')) status = 'Voided';
  else if (allSigned || groupStatus === 'COMPLETED') status = 'Signed';
  else if (sorted.some((m) => m.status === 'EXPIRED')) status = 'Expired';
  else if (signed.length > 0) status = `Signed ${signed.length}/${total}`;
  else if (sorted.some((m) => m.status === 'VIEWED')) status = 'Viewed';
  else if (sorted.some((m) => m.status === 'SENT')) status = 'Sent';
  else status = 'Draft';
  const done = status === 'Signed';
  const signedAt = done ? signed.map((m) => m.signedAt).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null : null;
  const waiting = !done && status !== 'Voided' && status !== 'Expired' && sentAt;
  return { status, sentAt, signedAt, leadToken: lead.token, daysWaiting: waiting ? Math.floor((now.getTime() - sentAt.getTime()) / 86_400_000) : null };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The six Data columns for a document, as lib/signing/writeback.ts writes them. */
export function dataFields(state: ReturnType<typeof documentState>, title: string, appUrl: string | null): Record<(typeof SIGNING_KEYS)[number], unknown> {
  return {
    signing_status: state.status,
    signing_document: title,
    signing_sent_at: state.sentAt?.toISOString() ?? null,
    signed_at: state.signedAt?.toISOString() ?? null,
    signed_document_url: state.status === 'Signed' && appUrl ? `${appUrl}/api/sign/${state.leadToken}/download?format=pdf` : null,
    days_waiting_to_sign: state.daysWaiting,
  };
}

// ───────────────────────────── plan (read only) ─────────────────────────────

interface Opts { appUrl: string | null; only: string | null }

export async function buildPlan(tx: Tx, opts: Opts): Promise<Plan> {
  const rows = await tx.$queryRawUnsafe<
    { id: string; workspaceId: string; org: string; groupId: string | null; batchId: string | null; signerOrder: number; signedAt: string; updatedAt: string; hasSignature: boolean; hasPdf: boolean; signedEventId: string | null; recordId: string | null; datasetId: string | null }[]
  >(
    `SELECT r.id, r."workspaceId", w."organizationId" AS org, r."groupId", r."batchId", r."signerOrder",
            to_char(r."signedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS') AS "signedAt", to_char(r."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS') AS "updatedAt",
            (r."signatureImage" IS NOT NULL AND r."signatureImage" <> '') AS "hasSignature", (r."signedPdfData" IS NOT NULL AND r."signedPdfData" <> '') AS "hasPdf",
            (SELECT a.id FROM "AuditLog" a WHERE a.action = 'SIGNING_REQUEST_SIGNED' AND a."targetId" = r.id ORDER BY a."createdAt" LIMIT 1) AS "signedEventId",
            r."fieldValues"->>'__recordId' AS "recordId", r."fieldValues"->>'__datasetId' AS "datasetId"
       FROM "SigningRequest" r JOIN "Workspace" w ON w.id = r."workspaceId"
      WHERE r.status = 'EXPIRED' AND r."signedAt" IS NOT NULL
      ORDER BY r.id`,
  );
  const candidates: Candidate[] = rows.map((r) => {
    const missing: string[] = [];
    if (!r.hasSignature) missing.push('no signature image');
    if (!r.hasPdf) missing.push('no signed PDF');
    if (!r.signedEventId) missing.push('no SIGNING_REQUEST_SIGNED audit event');
    return { ...r, restorable: missing.length === 0, missing };
  });
  const restorable = candidates.filter((c) => c.restorable && (!opts.only || c.id === opts.only));
  if (opts.only && !restorable.length) throw new GuardError(`--id=${opts.only} is not a restorable candidate (see the dry-run list).`);

  const statusRows = await tx.$queryRawUnsafe<{ status: string; n: number }[]>(`SELECT status::text AS status, count(*)::int AS n FROM "SigningRequest" GROUP BY 1`);
  const byStatus = Object.fromEntries(statusRows.map((s) => [s.status, s.n]));
  const total = statusRows.reduce((a, s) => a + s.n, 0);
  const signedAuditEvents = (await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "AuditLog" WHERE action = 'SIGNING_REQUEST_SIGNED'`))[0]!.n;
  const signedRows = byStatus.SIGNED ?? 0;

  const context: Plan['context'] = [];
  const data: DataPlan[] = [];
  const ids = new Set(restorable.map((c) => c.id));
  for (const c of restorable) {
    let groupStatus: string | null = null, groupSigned: number | null = null, groupTotal: number | null = null, membersAfter: string[] = [];
    let batchSignedCount: number | null = null, batchSignedRowsAfter: number | null = null;
    let members: Member[] = [];
    let title = '';
    if (c.groupId) {
      const g = (await tx.$queryRawUnsafe<{ status: string; signedCount: number; totalSigners: number }[]>(`SELECT status, "signedCount", "totalSigners" FROM "SigningGroup" WHERE id = $1`, c.groupId))[0];
      groupStatus = g?.status ?? null; groupSigned = g?.signedCount ?? null; groupTotal = g?.totalSigners ?? null;
    }
    const ms = await tx.$queryRawUnsafe<{ id: string; status: string; signerOrder: number; sentMs: bigint | null; signedMs: bigint | null; token: string; title: string }[]>(
      `SELECT id, status::text AS status, "signerOrder", (extract(epoch from "sentAt") * 1000)::bigint AS "sentMs", (extract(epoch from "signedAt") * 1000)::bigint AS "signedMs", token, title
         FROM "SigningRequest" WHERE ${c.groupId ? '"groupId" = $1' : 'id = $1'} ORDER BY "signerOrder"`,
      c.groupId ?? c.id,
    );
    members = ms.map((m) => ({ status: ids.has(m.id) ? 'SIGNED' : m.status, signerOrder: m.signerOrder, sentAt: m.sentMs === null ? null : new Date(Number(m.sentMs)), signedAt: m.signedMs === null ? null : new Date(Number(m.signedMs)), token: m.token }));
    membersAfter = members.map((m) => m.status);
    title = ms.find((m) => m.id === c.id)?.title ?? '';
    if (c.batchId) {
      const b = (await tx.$queryRawUnsafe<{ signedCount: number; rowsSigned: number }[]>(
        `SELECT b."signedCount", (SELECT count(*)::int FROM "SigningRequest" m WHERE m."batchId" = b.id AND m.status = 'SIGNED') AS "rowsSigned" FROM "SigningBatch" b WHERE b.id = $1`,
        c.batchId,
      ))[0];
      batchSignedCount = b?.signedCount ?? null;
      batchSignedRowsAfter = b ? b.rowsSigned + restorable.filter((x) => x.batchId === c.batchId).length : null;
    }
    const groupOk = !c.groupId || (groupStatus === 'COMPLETED' ? membersAfter.every((s) => s === 'SIGNED') && groupSigned === groupTotal : true);
    context.push({ requestId: c.id, groupStatus, groupSigned, groupTotal, membersAfter, batchSignedCount, batchSignedRowsAfter, consistent: groupOk && (batchSignedCount === null || batchSignedCount === batchSignedRowsAfter) });

    if (c.recordId && c.datasetId) {
      const rec = (await tx.$queryRawUnsafe<{ data: Record<string, unknown> }[]>(
        `SELECT r.data FROM "Record" r JOIN "Dataset" ds ON ds.id = r."datasetId" WHERE r.id = $1 AND r."datasetId" = $2 AND ds."workspaceId" = $3`,
        c.recordId, c.datasetId, c.workspaceId,
      ))[0];
      if (!rec) data.push({ requestId: c.id, recordId: c.recordId, datasetId: c.datasetId, found: false, changes: [] });
      else {
        if (!opts.appUrl) throw new GuardError('This request is linked to a Data row: pass --app-url=<the address the app is served at> so the signed-document link can be written.');
        const fields = dataFields(documentState(members, groupStatus, new Date()), title, opts.appUrl);
        const old = rec.data ?? {};
        const changes = SIGNING_KEYS.filter((k) => !same(old[k], fields[k])).map((k) => ({ key: k, old: old[k] ?? null, next: fields[k] }));
        data.push({ requestId: c.id, recordId: c.recordId, datasetId: c.datasetId, found: true, changes });
      }
    }
  }
  const planHash = sha256(JSON.stringify({ v: 1, r: restorable.map((c) => [c.id, c.updatedAt]), d: data.map((d) => [d.recordId, d.changes.filter((x) => x.key !== 'days_waiting_to_sign').map((x) => [x.key, x.next])]) })); // days_waiting changes every day: not part of the hash
  return {
    candidates, restorable, counts: { total, byStatus, signedRows, signedAuditEvents },
    after: { signedRows: signedRows + restorable.length, expiredRows: (byStatus.EXPIRED ?? 0) - restorable.length },
    context, data, planHash,
  };
}

export function report(p: Plan, title: string): string {
  const L: string[] = [title, ''];
  L.push(`Signing requests in total: ${fmt(p.counts.total)}   by status: ${Object.entries(p.counts.byStatus).sort().map(([k, v]) => `${k} ${v}`).join(', ')}`);
  L.push(`Candidates (EXPIRED but signedAt is set): ${p.candidates.length}`);
  for (const c of p.candidates) {
    L.push(`  ${c.id}  signed ${c.signedAt}Z  last modified ${c.updatedAt}Z  ${c.restorable ? 'RESTORABLE' : `NOT TOUCHED (${c.missing.join(', ')})`}`);
    L.push(`     evidence: signature ${c.hasSignature ? 'yes' : 'NO'}, signed PDF ${c.hasPdf ? 'yes' : 'NO'}, audit event ${c.signedEventId ?? 'NONE'}, group ${c.groupId ? 'yes' : 'no'}, batch ${c.batchId ? 'yes' : 'no'}`);
  }
  L.push('');
  for (const c of p.context) {
    L.push(`  ${c.requestId}: group ${c.groupStatus ?? '(none)'} ${c.groupSigned ?? '-'}/${c.groupTotal ?? '-'} signers, members after = [${c.membersAfter.join(', ')}], batch counter ${c.batchSignedCount ?? '-'} vs signed rows after ${c.batchSignedRowsAfter ?? '-'}  ->  ${c.consistent ? 'consistent' : 'NOT CONSISTENT (look before applying)'}`);
  }
  L.push('');
  if (!p.data.length) L.push('Data row: none of the requests to restore was sent from a Data sheet (no __recordId in its field values), so there is nothing to re-sync.');
  for (const d of p.data) {
    if (!d.found) L.push(`Data row for ${d.requestId}: linked to record ${d.recordId} but that row is not in the same workspace / no longer exists: nothing re-synced.`);
    else L.push(`Data row for ${d.requestId} (record ${d.recordId}): ${d.changes.length ? d.changes.map((c) => c.key === 'signing_status' ? `signing_status ${JSON.stringify(c.old)} -> ${JSON.stringify(c.next)}` : c.key).join(', ') : 'already correct'}. No automations are run.`);
  }
  L.push('');
  L.push(`WOULD RESTORE ${p.restorable.length} request(s) EXPIRED -> SIGNED`);
  L.push(`  SIGNED rows        ${p.counts.signedRows} -> ${p.after.signedRows}`);
  L.push(`  EXPIRED rows       ${p.counts.byStatus.EXPIRED ?? 0} -> ${p.after.expiredRows}`);
  L.push(`  SIGNING_REQUEST_SIGNED audit events ${p.counts.signedAuditEvents} (unchanged)   signed rows = audit events after: ${p.after.signedRows === p.counts.signedAuditEvents ? 'YES' : `NO (${p.after.signedRows} vs ${p.counts.signedAuditEvents})`}`);
  L.push(`plan hash ${p.planHash.slice(0, 16)}`);
  return L.join('\n');
}

// ───────────────────────────── commands ─────────────────────────────

function optsOf(args: Args): Opts {
  // Explicit only: Prisma loads the repository's .env on its own, and a link written into a Data row must not depend on that.
  const url = strFlag(args, 'app-url') ?? null;
  return { appUrl: url ? url.replace(/\/+$/, '') : null, only: strFlag(args, 'id') ?? null };
}

export async function dryRun(args: Args): Promise<Plan> {
  const target = resolveTarget(args);
  const prisma = connect(target);
  try {
    const plan = await readOnly(prisma, (tx) => buildPlan(tx, optsOf(args)));
    console.log(report(plan, `1.12 RESTORE SIGNED REQUEST: DRY RUN. Nothing is written. Database ${target.label}`));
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
      const plan = await buildPlan(tx, optsOf(args));
      const recordIds = plan.data.filter((d) => d.found).map((d) => d.recordId);
      const files = [
        { name: 'SigningRequest', table: 'SigningRequest', lines: await dumpRows(tx, 'SigningRequest', plan.restorable.map((c) => c.id)) },
        { name: 'Record', table: 'Record', lines: await dumpRows(tx, 'Record', recordIds) },
        { name: 'requests-to-restore', table: '(plan)', lines: plan.restorable.map((c) => JSON.stringify({ id: c.id, org: c.org, updatedAt: c.updatedAt })) },
        { name: 'data-rows', table: '(plan)', lines: plan.data.filter((d) => d.found).map((d) => JSON.stringify(d)) },
      ];
      return { plan, files };
    });
    const m = writeBackup(
      out,
      {
        correction: '1.12',
        scriptVersion: SCRIPT_VERSION,
        createdAtUtc: new Date().toISOString(),
        database: { host: target.host, port: target.port, name: target.database },
        planHash: plan.planHash,
        counts: { requests: plan.restorable.length, dataRows: plan.data.filter((d) => d.found).length },
        extra: { appUrl: optsOf(args).appUrl, only: optsOf(args).only },
      },
      files,
    );
    console.log(`Backup written to ${out}`);
    for (const [n, f] of Object.entries(m.files)) console.log(`  ${n.padEnd(22)} ${fmt(f.rows).padStart(4)} rows  sha256 ${f.sha256.slice(0, 12)}`);
    console.log(`Plan hash ${plan.planHash.slice(0, 16)}. This folder holds full rows (signature and signed PDF included): keep it on this laptop only.`);
  } finally {
    await prisma.$disconnect();
  }
}

export async function apply(args: Args): Promise<void> {
  const target = resolveTarget(args);
  requireConfirm(args, target);
  const dir = strFlag(args, 'backup');
  if (!dir) throw new GuardError('apply needs --backup=<folder made by the backup command>.');
  const bk = loadBackup(dir, '1.12');
  checkSameDatabase(bk.manifest, target);
  if (readJson(dir, 'applied.json')) throw new GuardError(`${dir} was already applied (applied.json exists). Take a new backup to run again.`);
  const expectRowsFlag = intFlag(args, 'expect-rows') ?? 1;
  const opts: Opts = { appUrl: (bk.manifest.extra.appUrl as string | null) ?? null, only: (bk.manifest.extra.only as string | null) ?? null };
  const prisma = connect(target);
  try {
    const result = await writeTx(prisma, async (tx) => {
      if ((await currentDatabase(tx)) !== target.database) throw new GuardError('Connected to a different database than --confirm names.');
      const plan = await buildPlan(tx, opts);
      const n = plan.restorable.length;
      if (n === 0 && bk.manifest.counts.requests! > 0) throw new GuardError('Nothing left to restore, but the backup expected a row: this was probably applied already. Nothing was written.');
      if (plan.planHash !== bk.manifest.planHash) throw new GuardError(`The data changed since the backup was taken (plan hash ${plan.planHash.slice(0, 12)} vs ${bk.manifest.planHash.slice(0, 12)}). Take a new backup.`);
      expectRows('requests the plan would restore, against --expect-rows', n, expectRowsFlag);
      if (n === 0) return { requests: 0, dataRows: 0, historyIds: [] as string[], changedKeys: {} as Record<string, string[]>, auditIds: [] as string[], planHash: plan.planHash };

      const ids = plan.restorable.map((c) => c.id);
      const locked = await tx.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM "SigningRequest" WHERE id = ANY($1::text[]) AND status = 'EXPIRED' AND "signedAt" IS NOT NULL FOR UPDATE`, ids);
      expectRows('requests locked that are still EXPIRED', locked.length, n);
      const upd = await tx.$executeRawUnsafe(
        `UPDATE "SigningRequest" SET status = 'SIGNED', "updatedAt" = (now() AT TIME ZONE 'UTC') WHERE id = ANY($1::text[]) AND status = 'EXPIRED' AND "signedAt" IS NOT NULL`,
        ids,
      );
      expectRows('rows touched by the SigningRequest update', upd, n);

      const historyIds: string[] = [];
      const changedKeys: Record<string, string[]> = {};
      let dataRows = 0;
      for (const d of plan.data) {
        if (!d.found || !d.changes.length) continue;
        const patch = Object.fromEntries(d.changes.map((c) => [c.key, c.next]));
        const u = await tx.$executeRawUnsafe(`UPDATE "Record" SET data = data || $2::jsonb, "updatedAt" = (now() AT TIME ZONE 'UTC') WHERE id = $1`, d.recordId, JSON.stringify(patch));
        expectRows('rows touched by the Data row update', u, 1);
        for (const c of d.changes) {
          const hid = newId();
          const h = await tx.$executeRawUnsafe(
            `INSERT INTO "RecordChangeHistory" (id, "recordId", "actorId", field, "oldValue", "newValue", reason, "createdAt") VALUES ($1, $2, NULL, $3, $4::jsonb, $5::jsonb, $6, (now() AT TIME ZONE 'UTC'))`,
            hid, d.recordId, c.key, JSON.stringify(c.old ?? null), JSON.stringify(c.next ?? null), 'Data correction 1.12: signed document restored (was wrongly set to Expired)',
          );
          expectRows('history rows inserted', h, 1);
          historyIds.push(hid);
        }
        changedKeys[d.recordId] = d.changes.map((c) => c.key);
        dataRows++;
      }

      const after = await buildPlan(tx, { ...opts, only: null });
      expectRows('SIGNED rows after the update', after.counts.signedRows, plan.after.signedRows);
      expectRows('EXPIRED rows after the update', after.counts.byStatus.EXPIRED ?? 0, plan.after.expiredRows);
      expectRows('SIGNING_REQUEST_SIGNED audit events (must not change)', after.counts.signedAuditEvents, plan.counts.signedAuditEvents);

      const auditIds: string[] = [];
      if (!args.flags['no-audit']) {
        for (const c of plan.restorable) {
          auditIds.push(await insertAudit(tx, { organizationId: c.org, action: 'DATA_CORRECTION_SIGNING_RESTORED', targetType: 'SigningRequest', targetId: c.id, metadata: { item: '1.12', from: 'EXPIRED', to: 'SIGNED', signedAt: `${c.signedAt}Z`, evidenceAuditId: c.signedEventId, dataRowResynced: plan.data.some((d) => d.requestId === c.id && d.found), backup: dir.split(/[\\/]/).pop() } }));
        }
      }
      return { requests: n, dataRows, historyIds, changedKeys, auditIds, planHash: plan.planHash };
    });
    writeJson(dir, 'applied.json', { appliedAtUtc: new Date().toISOString(), scriptVersion: SCRIPT_VERSION, ...result });
    console.log(result.requests === 0 ? 'Nothing to do: already up to date.' : `APPLIED in one transaction: ${result.requests} request(s) back to SIGNED, ${result.dataRows} Data row(s) re-synced, ${result.auditIds.length} audit row(s).`);
  } finally {
    await prisma.$disconnect();
  }
}

export async function rollback(args: Args): Promise<void> {
  const target = resolveTarget(args);
  requireConfirm(args, target);
  const dir = strFlag(args, 'backup');
  if (!dir) throw new GuardError('rollback needs --backup=<the folder apply used>.');
  const bk = loadBackup(dir, '1.12');
  checkSameDatabase(bk.manifest, target);
  const applied = readJson<{ requests: number; historyIds: string[]; changedKeys: Record<string, string[]>; auditIds: string[] }>(dir, 'applied.json');
  if (!applied) throw new GuardError('applied.json is missing: apply never completed on this backup, so there is nothing to roll back.');
  if (readJson(dir, 'rolled-back.json')) { console.log('Already rolled back (rolled-back.json exists). Nothing to do.'); return; }
  const reqBefore = bk.lines('SigningRequest').map((l) => JSON.parse(l) as { id: string; status: string; updatedAt: string });
  const recBefore = bk.lines('Record').map((l) => JSON.parse(l) as { id: string; data: Record<string, unknown>; updatedAt: string });
  expectRows('backup rows (SigningRequest) vs applied', reqBefore.length, applied.requests);
  const prisma = connect(target);
  try {
    await writeTx(prisma, async (tx) => {
      if ((await currentDatabase(tx)) !== target.database) throw new GuardError('Connected to a different database than --confirm names.');
      for (const r of reqBefore) {
        const n = await tx.$executeRawUnsafe(
          `UPDATE "SigningRequest" SET status = $2::"SigningRequestStatus", "updatedAt" = $3::timestamp WHERE id = $1 AND status = 'SIGNED'`,
          r.id, r.status, r.updatedAt,
        );
        expectRows(`rows restored for request ${r.id}`, n, 1);
      }
      for (const rec of recBefore) {
        const keys = applied.changedKeys[rec.id] ?? [];
        if (!keys.length) continue;
        const keep = Object.fromEntries(keys.filter((k) => k in (rec.data ?? {})).map((k) => [k, rec.data[k]]));
        const n = await tx.$executeRawUnsafe(`UPDATE "Record" SET data = (data - $2::text[]) || $3::jsonb, "updatedAt" = $4::timestamp WHERE id = $1`, rec.id, keys, JSON.stringify(keep), rec.updatedAt);
        expectRows(`rows restored for Data row ${rec.id}`, n, 1);
      }
      if (applied.historyIds.length) expectRows('history rows deleted', await tx.$executeRawUnsafe(`DELETE FROM "RecordChangeHistory" WHERE id = ANY($1::text[])`, applied.historyIds), applied.historyIds.length);
      if (applied.auditIds.length) expectRows('audit rows deleted', await tx.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE id = ANY($1::text[])`, applied.auditIds), applied.auditIds.length);
    });
    writeJson(dir, 'rolled-back.json', { rolledBackAtUtc: new Date().toISOString(), requests: reqBefore.length, dataRows: recBefore.length });
    console.log(`ROLLED BACK in one transaction: ${reqBefore.length} request(s) back to their earlier status, ${recBefore.length} Data row(s) restored, ${applied.auditIds.length} audit row(s) removed.`);
  } finally {
    await prisma.$disconnect();
  }
}
