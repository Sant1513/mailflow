/**
 * Synthetic data for the Package F (polish) rendered checks. NEVER for a real database: it refuses to
 * run unless DATABASE_URL points at 127.0.0.1:5516 (the throwaway Postgres of this work), and every
 * name, address and number in it is invented.
 *
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:5516/mf_f npx tsx scripts/qa-polish-seed.ts
 *
 * Prints JSON { admin: { token, ... }, operator: { token, ... }, campaigns: { ... } }. The tokens are
 * NextAuth database sessions for the fixture users, to use as the `next-auth.session-token` cookie.
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import { Role } from '@prisma/client';
import { prisma } from '../lib/db/client';

const url = process.env.DATABASE_URL ?? '';
if (!/@(127\.0\.0\.1|localhost):5516\//.test(url)) {
  console.error('Refusing to run: DATABASE_URL must point at the scratch Postgres on 127.0.0.1:5516.');
  process.exit(2);
}

const DOMAIN = 'polish-scratch.example';
const now = Date.now();
const hoursAgo = (h: number) => new Date(now - h * 3_600_000);
const daysAgo = (d: number, hourOfDay = 11) => new Date(now - d * 86_400_000 - (new Date(now).getUTCHours() - hourOfDay) * 3_600_000);
const id = () => crypto.randomBytes(12).toString('hex');
const chunk = <T,>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

async function session(userId: string) {
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.session.create({ data: { sessionToken: token, userId, expires: new Date(now + 24 * 3_600_000) } });
  return token;
}

async function main() {
  const org = await prisma.organization.create({ data: { name: 'Polish Scratch Co', allowedDomain: DOMAIN } });
  const unit = await prisma.orgUnit.create({ data: { organizationId: org.id, name: 'Scratch unit', domains: [DOMAIN] } });
  const admin = await prisma.user.create({ data: { organizationId: org.id, orgUnitId: unit.id, googleId: 'pf-admin', email: `admin@${DOMAIN}`, name: 'Asha Admin', role: Role.SUPER_ADMIN } });
  const operator = await prisma.user.create({ data: { organizationId: org.id, orgUnitId: unit.id, googleId: 'pf-op', email: `op@${DOMAIN}`, name: 'Omar Operator', role: Role.OPERATOR } });
  const ws = await prisma.workspace.create({ data: { organizationId: org.id, orgUnitId: unit.id, ownerId: admin.id, name: 'Scratch workspace' } });
  const wsOp = await prisma.workspace.create({ data: { organizationId: org.id, orgUnitId: unit.id, ownerId: operator.id, name: 'Operator workspace' } });
  void wsOp;
  const account = await prisma.emailProviderAccount.create({ data: { organizationId: org.id, workspaceId: ws.id, userId: admin.id, emailAddress: `box@${DOMAIN}`, status: 'DISCONNECTED' } });
  const dataset = await prisma.dataset.create({ data: { organizationId: org.id, workspaceId: ws.id, ownerId: admin.id, name: 'Scratch recipients' } });
  const template = await prisma.template.create({ data: { organizationId: org.id, workspaceId: ws.id, ownerId: admin.id, name: 'Scratch template' } });
  const version = await prisma.templateVersion.create({ data: { templateId: template.id, version: 1, subject: 'Hello {{name}}', html: '<html><body><h1>Hello</h1><p>This is a scratch email.</p></body></html>', variables: [], createdById: admin.id } });

  // ── Campaigns ──────────────────────────────────────────────────────────────
  const mkCampaign = (name: string, status: 'DRAFT' | 'COMPLETED' | 'RUNNING' | 'PAUSED') =>
    prisma.campaign.create({ data: { organizationId: org.id, workspaceId: ws.id, name, datasetId: dataset.id, templateId: template.id, templateVersionId: version.id, createdById: admin.id, status, senderAccountId: account.id } });

  const c1 = await mkCampaign('Winter Open Day Invitation', 'COMPLETED'); // 2,100 audience: 2,035 sent, 40 failed, 25 skipped
  const c2 = await mkCampaign('Scholarship Deadline Reminder', 'COMPLETED'); // bouncy list: 300 sent, 80 bounced
  const c3 = await mkCampaign('Spring Webinar (sending now)', 'RUNNING'); // 50 sent, 550 queued
  const c4 = await mkCampaign('Alumni Push (paused)', 'PAUSED'); // 50 sent, 100 queued
  const c5 = await mkCampaign('Draft Newsletter', 'DRAFT');

  type Spec = { campaign: { id: string }; label: string; sent: number; failed: number; skipped: number; queued: number; spreadDays: number; openers: number; clickers: number; bounced: number; replies: number; tag: string };
  const specs: Spec[] = [
    { campaign: c1, label: 'BATCH-1', sent: 2035, failed: 40, skipped: 25, queued: 0, spreadDays: 20, openers: 734, clickers: 90, bounced: 12, replies: 20, tag: 'a' },
    { campaign: c2, label: 'BATCH-2', sent: 300, failed: 0, skipped: 0, queued: 0, spreadDays: 3, openers: 153, clickers: 20, bounced: 80, replies: 5, tag: 'b' },
    { campaign: c3, label: 'BATCH-3', sent: 50, failed: 0, skipped: 0, queued: 550, spreadDays: 0, openers: 12, clickers: 2, bounced: 0, replies: 1, tag: 'c' },
    { campaign: c4, label: 'BATCH-4', sent: 50, failed: 0, skipped: 0, queued: 100, spreadDays: 1, openers: 8, clickers: 1, bounced: 0, replies: 0, tag: 'd' },
  ];

  for (const sp of specs) {
    const total = sp.sent + sp.failed + sp.skipped + sp.queued;
    const batch = await prisma.batch.create({
      data: { campaignId: sp.campaign.id, label: sp.label, total, validCount: sp.sent + sp.failed + sp.queued, sentCount: sp.sent, failedCount: sp.failed, skippedCount: sp.skipped, status: sp.queued > 0 ? (sp.campaign === c4 ? 'PAUSED' : 'RUNNING') : 'COMPLETED' },
    });
    const rows = Array.from({ length: total }, (_, i) => {
      const status = i < sp.sent ? 'SENT' : i < sp.sent + sp.failed ? 'FAILED' : i < sp.sent + sp.failed + sp.skipped ? 'SKIPPED' : 'QUEUED';
      const to = `${sp.tag}${i}@recipients.${DOMAIN}`;
      // Sends are spread over the last `spreadDays` days (IST evening hours, so day buckets near midnight are exercised).
      const day = sp.spreadDays > 0 ? i % sp.spreadDays : 0;
      const sentAt = status === 'SENT' ? (sp.spreadDays > 0 ? new Date(daysAgo(day, 18).getTime() + (i % 7) * 3_600_000) : hoursAgo(1 + (i % 3))) : null;
      return { status, to, i, sentAt, recordId: id(), jobId: id() };
    });
    for (const part of chunk(rows, 500)) {
      await prisma.record.createMany({ data: part.map((r) => ({ id: r.recordId, datasetId: dataset.id, data: { Email: r.to, Name: `Person ${r.i}` } })) });
      await prisma.emailJob.createMany({
        data: part.map((r) => ({
          id: r.jobId, batchId: batch.id, campaignId: sp.campaign.id, recordId: r.recordId, templateVersionId: version.id, emailProviderAccountId: account.id,
          status: r.status as 'SENT' | 'FAILED' | 'SKIPPED' | 'QUEUED', toEmail: r.to, fromName: 'Scratch', fromEmail: account.emailAddress, subject: `Hello person ${r.i}`, html: '<p>Hi</p>',
          sentAt: r.sentAt, lastAttemptAt: r.status === 'QUEUED' ? null : (r.sentAt ?? hoursAgo(2)), errorMessage: r.status === 'FAILED' ? 'Mailbox boom' : null,
          skipReason: r.status === 'SKIPPED' ? 'Unsubscribed earlier' : null, gmailThreadId: r.status === 'SENT' ? `thr-${sp.tag}-${r.i}` : null,
        })),
      });
    }
    const sentRows = rows.filter((r) => r.status === 'SENT');
    // Openers: the first `openers` sent rows open once, every third opens a second time; clickers are the first `clickers`.
    const events: { id: string; campaignId: string; emailJobId: string; email: string; type: string; url: string | null; userAgent: string; automated: boolean; createdAt: Date }[] = [];
    sentRows.slice(0, sp.openers).forEach((r, k) => {
      const at = new Date(r.sentAt!.getTime() + (10 + (k % 50)) * 60_000);
      events.push({ id: id(), campaignId: sp.campaign.id, emailJobId: r.jobId, email: r.to, type: 'OPEN', url: null, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36', automated: false, createdAt: at });
      if (k % 3 === 0) events.push({ id: id(), campaignId: sp.campaign.id, emailJobId: r.jobId, email: r.to, type: 'OPEN', url: null, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17) Mobile/15E148', automated: false, createdAt: new Date(at.getTime() + 3_600_000) });
    });
    sentRows.slice(0, sp.clickers).forEach((r, k) =>
      events.push({ id: id(), campaignId: sp.campaign.id, emailJobId: r.jobId, email: r.to, type: 'CLICK', url: k % 2 ? 'https://example.com/apply' : 'https://example.com/brochure', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0', automated: false, createdAt: new Date(r.sentAt!.getTime() + 20 * 60_000) }),
    );
    for (const part of chunk(events, 1000)) await prisma.emailTrackingEvent.createMany({ data: part });
    // Bounces: suppressions with the campaign (source BOUNCE), for sent rows near the end of the list.
    const bouncedRows = sentRows.slice(sentRows.length - sp.bounced);
    if (bouncedRows.length) await prisma.emailSuppression.createMany({ data: bouncedRows.map((r) => ({ workspaceId: ws.id, email: r.to, reason: 'BOUNCED', source: 'BOUNCE', campaignId: sp.campaign.id, remark: "Address doesn't exist", category: 'USER_UNKNOWN', createdAt: r.sentAt! })), skipDuplicates: true });
    // Replies: conversations on threads of the first `replies` sent rows.
    for (const r of sentRows.slice(0, sp.replies)) {
      const contact = await prisma.contact.create({ data: { organizationId: org.id, workspaceId: ws.id, primaryEmail: r.to, name: `Person ${r.i}` } });
      const conv = await prisma.conversation.create({
        data: { organizationId: org.id, workspaceId: ws.id, ownerId: admin.id, contactId: contact.id, recipientEmail: r.to, subject: `Re: Hello person ${r.i}`, emailProviderAccountId: account.id, gmailThreadId: `thr-${sp.tag}-${r.i}`, status: r.i % 2 ? 'RESOLVED' : 'OPEN', firstMessageAt: r.sentAt, lastMessageAt: new Date(r.sentAt!.getTime() + 2 * 3_600_000), messageCount: 2, unread: r.i % 3 === 0 },
      });
      await prisma.conversationMessage.create({ data: { conversationId: conv.id, direction: 'INBOUND', classification: 'HUMAN_REPLY', senderEmail: r.to, recipientEmail: account.emailAddress, subject: `Re: Hello person ${r.i}`, plainTextBody: 'Yes please.', receivedAt: new Date(r.sentAt!.getTime() + 2 * 3_600_000), gmailThreadId: `thr-${sp.tag}-${r.i}` } });
    }
  }

  // ── Notifications, audit log, signing requests are seeded by later steps of the polish work (see qa-polish-seed-extra) ──
  void c5;

  const out = {
    admin: { token: await session(admin.id), email: admin.email, id: admin.id },
    operator: { token: await session(operator.id), email: operator.email, id: operator.id },
    org: org.id,
    workspace: ws.id,
    account: account.id,
    campaigns: { completed: c1.id, bouncy: c2.id, running: c3.id, paused: c4.id, draft: c5.id },
  };
  console.log(JSON.stringify(out));
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
