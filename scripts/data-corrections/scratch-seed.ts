/**
 * Synthetic data for rehearsing the data corrections on a SCRATCH database (never production).
 * The shapes copy production's (counts of events by user agent and timing, 87 Recruiter sends of five kinds, the
 * 16 signing requests with one flipped to EXPIRED), measured with SELECT-only queries on 14 Dec 2026. Nothing here is
 * real data: example.com addresses, invented names.
 */
import { PrismaClient } from '@prisma/client';

export type Prisma$ = PrismaClient;

/** Only a throw-away database on this machine, named mf_dc*, and never the laptop's live port. */
export function assertScratch(url: string): void {
  const u = new URL(url);
  const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
  if (!['127.0.0.1', 'localhost'].includes(u.hostname)) throw new Error(`Refusing: ${u.hostname} is not this machine.`);
  if (u.port === '5433' || u.port === '' || u.port === '5432') throw new Error(`Refusing: port ${u.port || '(default)'} is not a scratch port.`);
  if (!db.startsWith('mf_dc')) throw new Error(`Refusing: database "${db}" is not named mf_dc*.`);
}

const AGE_MS = { 'A_le_-60s': -120_000, 'B_-60s_0': -30_000, C_0_60s: 30_000, D_60s_10m: 300_000, E_ge_10m: 10_800_000 } as const;
export type AgeClass = keyof typeof AGE_MS;

export interface EventShape {
  type: 'OPEN' | 'CLICK';
  ua: string | null;
  automated: boolean;
  age_class: AgeClass;
  n: number;
  /** What the current rule must do with these (by design of the case, independent of the rule's code). */
  expect?: 'flag' | 'person' | 'already';
  reason?: string | null;
}

const WIN109 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36';
const GMAIL = 'Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

/** A compact shape that exercises every branch of lib/email/botDetect.ts, in about production's proportions. */
export const DEFAULT_EVENT_SHAPE: EventShape[] = [
  { type: 'OPEN', ua: GMAIL, automated: false, age_class: 'E_ge_10m', n: 900, expect: 'person' },
  { type: 'OPEN', ua: GMAIL, automated: false, age_class: 'C_0_60s', n: 120, expect: 'flag' }, // a minute rule beats the Gmail exemption
  { type: 'OPEN', ua: IPHONE, automated: false, age_class: 'E_ge_10m', n: 400, expect: 'person' },
  { type: 'OPEN', ua: CHROME, automated: false, age_class: 'D_60s_10m', n: 300, expect: 'person' },
  { type: 'OPEN', ua: CHROME, automated: false, age_class: 'C_0_60s', n: 200, expect: 'flag' },
  { type: 'OPEN', ua: CHROME, automated: false, age_class: 'B_-60s_0', n: 15, expect: 'flag' }, // just before the send was stamped
  { type: 'OPEN', ua: CHROME, automated: false, age_class: 'A_le_-60s', n: 6, expect: 'person' }, // wrong send time: left alone
  { type: 'OPEN', ua: 'Mozilla/5.0', automated: false, age_class: 'E_ge_10m', n: 350, expect: 'flag' }, // Apple Mail Privacy Protection
  { type: 'OPEN', ua: WIN109, automated: false, age_class: 'D_60s_10m', n: 80, expect: 'flag' }, // Defender second pass
  { type: 'OPEN', ua: WIN109, automated: false, age_class: 'E_ge_10m', n: 40, expect: 'person' },
  { type: 'OPEN', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; Trident/7.0) like Gecko Edge/12.246', automated: false, age_class: 'E_ge_10m', n: 30, expect: 'flag' },
  { type: 'OPEN', ua: 'Mozilla/5.0 Microsoft Office/16.0 SafeLinks', automated: false, age_class: 'E_ge_10m', n: 10, expect: 'flag' },
  { type: 'OPEN', ua: null, automated: false, age_class: 'E_ge_10m', n: 1, expect: 'flag' },
  { type: 'OPEN', ua: CHROME, automated: true, age_class: 'C_0_60s', n: 300, expect: 'already', reason: 'opened within seconds of delivery' },
  { type: 'OPEN', ua: 'Mozilla/5.0 Microsoft Office/16.0 SafeLinks', automated: true, age_class: 'E_ge_10m', n: 12, expect: 'already', reason: 'Microsoft link scanner' },
  { type: 'CLICK', ua: CHROME, automated: false, age_class: 'E_ge_10m', n: 100, expect: 'person' },
  { type: 'CLICK', ua: 'python-requests/2.31', automated: false, age_class: 'E_ge_10m', n: 5, expect: 'flag' }, // clicks are only touched with --include-clicks
];

export interface BlastKinds { noGroups: number; noOpens: number; preOnly: number; straddling: number; postOnly: number }
/** Production on 14 Dec 2026: 87 sends = 11 without messages + 5 without opens + 37 pre-only + 20 straddling + 14 post-only (cut-off 4 Dec 10:09:28.448 UTC). */
export const PROD_BLAST_KINDS: BlastKinds = { noGroups: 11, noOpens: 5, preOnly: 37, straddling: 20, postOnly: 14 };

const T = (s: string) => `timestamp '${s}'`;

/** Empties every table of the scratch database (some tables, e.g. RecruiterBlast, have no foreign key to Organization). */
export async function resetScratch(p: Prisma$): Promise<void> {
  const tables = await p.$queryRawUnsafe<{ t: string }[]>(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE '\\_prisma%'`);
  await p.$executeRawUnsafe(`TRUNCATE ${tables.map((x) => `"${x.t}"`).join(', ')} CASCADE`);
}

export interface Ids { org: string; user: string; ws: string; ds: string; camp: string; batch: string; tv: string }

export async function seedParents(p: Prisma$): Promise<Ids> {
  const ids: Ids = { org: 'dc_org1', user: 'dc_user1', ws: 'dc_ws1', ds: 'dc_ds1', camp: 'dc_camp1', batch: 'dc_batch1', tv: 'dc_tv1' };
  const now = T('2026-09-01 00:00:00');
  await p.$executeRawUnsafe(`INSERT INTO "Organization" (id, name, "allowedDomain", "updatedAt") VALUES ('dc_org1', 'Scratch Co', 'example.com', ${now})`);
  await p.$executeRawUnsafe(`INSERT INTO "User" (id, "organizationId", email, name, "updatedAt") VALUES ('dc_user1', 'dc_org1', 'owner@example.com', 'Scratch Owner', ${now})`);
  await p.$executeRawUnsafe(`INSERT INTO "Workspace" (id, "organizationId", "ownerId", name, "updatedAt") VALUES ('dc_ws1', 'dc_org1', 'dc_user1', 'Scratch workspace', ${now})`);
  await p.$executeRawUnsafe(`INSERT INTO "Dataset" (id, "organizationId", "workspaceId", "ownerId", name, "updatedAt") VALUES ('dc_ds1', 'dc_org1', 'dc_ws1', 'dc_user1', 'Scratch sheet', ${now})`);
  await p.$executeRawUnsafe(`INSERT INTO "Template" (id, "organizationId", "workspaceId", "ownerId", name, "updatedAt") VALUES ('dc_tpl1', 'dc_org1', 'dc_ws1', 'dc_user1', 'Scratch template', ${now})`);
  await p.$executeRawUnsafe(`INSERT INTO "TemplateVersion" (id, "templateId", version, subject, html, variables, "createdById") VALUES ('dc_tv1', 'dc_tpl1', 1, 'Hello', '<p>Hello</p>', '[]'::jsonb, 'dc_user1')`);
  await p.$executeRawUnsafe(`INSERT INTO "Campaign" (id, "organizationId", "workspaceId", name, "datasetId", "templateId", "templateVersionId", "createdById", "updatedAt") VALUES ('dc_camp1', 'dc_org1', 'dc_ws1', 'Scratch campaign', 'dc_ds1', 'dc_tpl1', 'dc_tv1', 'dc_user1', ${now})`);
  await p.$executeRawUnsafe(`INSERT INTO "Batch" (id, "campaignId", label, "updatedAt") VALUES ('dc_batch1', 'dc_camp1', 'Scratch batch', ${now})`);
  return ids;
}

/** Events with their jobs and records. One job per event; sends spread over Oct-Dec 2026. Returns how many were made. */
export async function seedEvents(p: Prisma$, shape: EventShape[]): Promise<{ total: number; expect: { flag: number; person: number; already: number; flagOpen: number } }> {
  let next = 1;
  const expect = { flag: 0, person: 0, already: 0, flagOpen: 0 };
  for (const g of shape) {
    const a = next, b = next + g.n - 1;
    next += g.n;
    await p.$executeRawUnsafe(`INSERT INTO "Record" (id, "datasetId", data, "updatedAt") SELECT 'dc_rec_' || i, 'dc_ds1', '{}'::jsonb, ${T('2026-10-01 00:00:00')} FROM generate_series($1::int, $2::int) AS i`, a, b);
    await p.$executeRawUnsafe(
      `INSERT INTO "EmailJob" (id, "batchId", "campaignId", "recordId", "templateVersionId", status, "toEmail", "fromName", "fromEmail", subject, html, "sentAt", "updatedAt")
       SELECT 'dc_job_' || i, 'dc_batch1', 'dc_camp1', 'dc_rec_' || i, 'dc_tv1', 'SENT', 'recipient' || i || '@example.com', 'Sender', 'sender@example.com', 'Subject', '<p>x</p>',
              ${T('2026-10-01 08:00:00')} + ((i % 4000) * interval '23 minutes'), ${T('2026-10-01 00:00:00')}
         FROM generate_series($1::int, $2::int) AS i`,
      a, b,
    );
    await p.$executeRawUnsafe(
      `INSERT INTO "EmailTrackingEvent" (id, "campaignId", "emailJobId", email, type, "userAgent", automated, "automatedReason", "createdAt")
       SELECT 'dc_evt_' || i, 'dc_camp1', 'dc_job_' || i, 'recipient' || i || '@example.com', $3, $4, $5::boolean, $6,
              ${T('2026-10-01 08:00:00')} + ((i % 4000) * interval '23 minutes') + ($7::int * interval '1 millisecond')
         FROM generate_series($1::int, $2::int) AS i`,
      a, b, g.type, g.ua, g.automated, g.automated ? (g.reason ?? 'opened within seconds of delivery') : null, AGE_MS[g.age_class],
    );
    if (g.expect === 'flag') { expect.flag += g.n; if (g.type === 'OPEN') expect.flagOpen += g.n; }
    else if (g.expect === 'already') expect.already += g.n;
    else expect.person += g.n;
  }
  return { total: next - 1, expect };
}

/** Recruiter sends of the five kinds, scaled down (a handful of messages each). Boundary cases at the cut-off included. */
export async function seedRecruiter(p: Prisma$, kinds: BlastKinds, cutoff = '2026-12-04 10:09:28.448'): Promise<{ blasts: number; expectFlag: number; expectStraddling: number; ids: string[] }> {
  let n = 0;
  const mk = async (kind: keyof BlastKinds, i: number): Promise<string> => {
    const id = `dc_blast_${kind}_${i}`;
    n++;
    await p.$executeRawUnsafe(
      `INSERT INTO "RecruiterBlast" (id, "organizationId", "workspaceId", "createdById", name, subject, html, "plainText", body, mode, status, "createdAt", "updatedAt")
       VALUES ($1, 'dc_org1', 'dc_ws1', 'dc_user1', $2, 'Subject', '<p>x</p>', 'x', 'x', $3, 'COMPLETED', ${T('2026-11-20 10:00:00')}, ${T('2026-12-01 10:00:00')})`,
      id, `Send ${id}`, i % 8 === 0 ? 'BCC' : 'INDIVIDUAL',
    );
    return id;
  };
  const group = async (blastId: string, seq: number, openCount: number, firstOpened: string | null) => {
    await p.$executeRawUnsafe(
      `INSERT INTO "RecruiterBlastGroup" (id, "blastId", seq, status, "recipientCount", "sentAt", "openCount", "firstOpenedAt", "lastOpenedAt", "createdAt")
       VALUES ($1, $2, $3, 'SENT', 1, ${T('2026-11-25 09:00:00')}, $4, $5::timestamp, $5::timestamp, ${T('2026-11-25 09:00:00')})`,
      `${blastId}_g${seq}`, blastId, seq, openCount, firstOpened,
    );
  };
  const ids: string[] = [];
  for (let i = 0; i < kinds.noGroups; i++) await mk('noGroups', i);
  for (let i = 0; i < kinds.noOpens; i++) { const b = await mk('noOpens', i); await group(b, 1, 0, null); await group(b, 2, 0, null); }
  for (let i = 0; i < kinds.preOnly; i++) {
    const b = await mk('preOnly', i); ids.push(b);
    // boundary and odd cases, each alone in its send: a counter without a first-open time (2 such messages in production),
    // and an open recorded in the very last millisecond before the cut-off
    if (i === 0) await group(b, 1, 2, null);
    else if (i === 1) await group(b, 1, 1, '2026-12-04 10:09:28.447');
    else { await group(b, 1, 3, '2026-11-26 11:00:00'); await group(b, 2, 1, '2026-12-02 08:15:00'); await group(b, 3, 0, null); }
  }
  for (let i = 0; i < kinds.straddling; i++) {
    const b = await mk('straddling', i); ids.push(b);
    await group(b, 1, 2, '2026-12-01 10:00:00'); await group(b, 2, 1, '2026-12-05 10:00:00'); await group(b, 3, 4, '2026-12-08 22:30:00'); await group(b, 4, 0, null);
  }
  for (let i = 0; i < kinds.postOnly; i++) {
    const b = await mk('postOnly', i);
    // the exact cut-off millisecond is NOT before it
    if (i === 0) await group(b, 1, 1, cutoff);
    else { await group(b, 1, 1, '2026-12-05 06:00:00'); await group(b, 2, 2, '2026-12-09 12:00:00'); }
  }
  return { blasts: n, expectFlag: kinds.preOnly + kinds.straddling, expectStraddling: kinds.straddling, ids };
}

export interface SigningSeed { corruptedId: string; signedIds: string[]; decoyId: string | null; linkedRecordId: string | null }

/**
 * The 16 signing requests of production: DRAFT 1, SIGNED 10, EXPIRED 3, VOIDED 2, one of the EXPIRED ones carrying
 * signedAt + signature + signed PDF + a SIGNING_REQUEST_SIGNED audit event (member 1 of a 3-signer group that is
 * COMPLETED, in a batch whose counter says 3). 11 SIGNED audit events in all.
 */
export async function seedSigning(p: Prisma$, opts: { linkedDataRow?: boolean; decoy?: boolean; second?: boolean } = {}): Promise<SigningSeed> {
  const t = (s: string) => T(s);
  const mkReq = async (id: string, status: string, extra: { groupId?: string | null; batchId?: string | null; signedAt?: string | null; sig?: boolean; fieldValues?: string; order?: number } = {}) => {
    await p.$executeRawUnsafe(
      `INSERT INTO "SigningRequest" (id, "workspaceId", "batchId", "groupId", title, content, "recipientName", "recipientEmail", "fieldValues", token, status, "signerOrder", "expiresAt", "sentAt", "viewedAt", "signedAt", "signatureImage", "signedPdfData", "sentById", "createdAt", "updatedAt")
       VALUES ($1, 'dc_ws1', $2, $3, 'Offer letter', '<p>x</p>', 'Scratch Signer', $1 || '@example.com', $4::jsonb, 'dc_tok_' || $1, $5::"SigningRequestStatus", $6, ${t('2026-10-01 08:06:47')}, ${t('2026-09-24 08:06:47')}, ${t('2026-09-24 08:09:11')}, $7::timestamp, $8, $9, 'dc_user1', ${t('2026-09-24 08:00:00')}, ${t('2026-10-05 12:43:33')})`,
      id, extra.batchId ?? null, extra.groupId ?? null, extra.fieldValues ?? '{}', status, extra.order ?? 0, extra.signedAt ?? null,
      extra.sig ? 'data:image/png;base64,iVBORw0KGgo=' : null, extra.sig ? 'JVBERi0xLjQKJSUlRU9G' : null,
    );
  };
  const audit = async (id: string, targetId: string) =>
    p.$executeRawUnsafe(`INSERT INTO "AuditLog" (id, "organizationId", action, "targetType", "targetId", "createdAt") VALUES ($1, 'dc_org1', 'SIGNING_REQUEST_SIGNED', 'SigningRequest', $2, ${t('2026-09-24 08:10:43')})`, id, targetId);

  await p.$executeRawUnsafe(`INSERT INTO "SigningBatch" (id, "workspaceId", title, "totalCount", "sentCount", "signedCount", "createdById", "updatedAt") VALUES ('dc_sbatch1', 'dc_ws1', 'Offer batch', 3, 1, 3, 'dc_user1', ${t('2026-09-24 08:13:37')})`);
  await p.$executeRawUnsafe(`INSERT INTO "SigningGroup" (id, "workspaceId", "batchId", "signingOrder", "totalSigners", "signedCount", status, "updatedAt") VALUES ('dc_sgroup1', 'dc_ws1', 'dc_sbatch1', 'SEQUENTIAL', 3, 3, 'COMPLETED', ${t('2026-09-24 08:13:37')})`);

  let linkedRecordId: string | null = null;
  let corruptedFields = '{}';
  if (opts.linkedDataRow) {
    linkedRecordId = 'dc_rec_signed1';
    const data = { 'Student name': 'Scratch Student', signing_status: 'Expired', signing_document: 'Offer letter', signing_sent_at: '2026-09-24T08:06:47.000Z', signed_at: null, signed_document_url: null, days_waiting_to_sign: null };
    await p.$executeRawUnsafe(`INSERT INTO "Record" (id, "datasetId", data, "updatedAt") VALUES ($1, 'dc_ds1', $2::jsonb, ${t('2026-10-05 12:43:33')})`, linkedRecordId, JSON.stringify(data));
    corruptedFields = JSON.stringify({ __recordId: linkedRecordId, __datasetId: 'dc_ds1' });
  }
  // the corrupted one: signer 1 of the group, EXPIRED although signed
  await mkReq('dc_req_corrupted', 'EXPIRED', { groupId: 'dc_sgroup1', batchId: 'dc_sbatch1', signedAt: '2026-09-24 08:10:37', sig: true, fieldValues: corruptedFields, order: 0 });
  await audit('dc_aud_corrupted', 'dc_req_corrupted');
  const signedIds: string[] = [];
  // the other two group members (SIGNED)
  for (const [i, order] of [[1, 1], [2, 2]] as const) {
    const id = `dc_req_grp${i}`; signedIds.push(id);
    await mkReq(id, 'SIGNED', { groupId: 'dc_sgroup1', batchId: 'dc_sbatch1', signedAt: '2026-09-24 08:12:00', sig: true, order });
    await audit(`dc_aud_grp${i}`, id);
  }
  // eight more SIGNED requests on their own (10 SIGNED rows in all) with their audit events
  for (let i = 1; i <= 8; i++) {
    const id = `dc_req_signed${i}`; signedIds.push(id);
    await mkReq(id, 'SIGNED', { signedAt: `2026-10-0${i} 09:00:00`, sig: true });
    await audit(`dc_aud_signed${i}`, id);
  }
  // two genuinely expired (never signed), one draft, two voided
  await mkReq('dc_req_expired1', 'EXPIRED'); await mkReq('dc_req_expired2', 'EXPIRED');
  await mkReq('dc_req_draft1', 'DRAFT');
  await mkReq('dc_req_void1', 'VOIDED'); await mkReq('dc_req_void2', 'VOIDED');
  let decoyId: string | null = null;
  if (opts.decoy) { decoyId = 'dc_req_decoy'; await mkReq(decoyId, 'EXPIRED', { signedAt: '2026-10-02 10:00:00', sig: true }); } // signedAt but no audit event: must NOT be touched
  if (opts.second) { await mkReq('dc_req_corrupted2', 'EXPIRED', { signedAt: '2026-10-03 10:00:00', sig: true }); await audit('dc_aud_corrupted2', 'dc_req_corrupted2'); }
  return { corruptedId: 'dc_req_corrupted', signedIds, decoyId, linkedRecordId };
}

/** One hash per table over every column of every row: equal before and after means nothing changed. */
export async function fingerprint(p: Prisma$, tables = ['EmailTrackingEvent', 'EmailJob', 'RecruiterBlast', 'RecruiterBlastGroup', 'SigningRequest', 'SigningGroup', 'SigningBatch', 'Record', 'RecordChangeHistory', 'AuditLog']): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of tables) {
    const r = await p.$queryRawUnsafe<{ h: string }[]>(`SELECT md5(coalesce(string_agg(md5(x::text), '' ORDER BY x.id), '')) AS h FROM "${t}" x`);
    out[t] = r[0]!.h;
  }
  return out;
}
