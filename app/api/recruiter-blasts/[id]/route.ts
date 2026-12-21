import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db/client';
import { withErrorHandling } from '@/lib/api/respond';
import { audit } from '@/lib/audit/log';
import { loadBlast, requireBlastAdmin, sendableMailboxes, requireBlastReader } from '@/lib/recruiterSend/access';
import { orgOfSend, resolveSendOrg, sendableOrgs } from '@/lib/orgs/units';
import { buildBody, clampGap, MAX_GROUP_SIZE, previewHtml, type BlastMode } from '@/lib/recruiterSend/core';
import { personalisedPreview } from '@/lib/recruiterSend/plan';
import { followUpSubject } from '@/lib/recruiterSend/followUp';
import { sanitizeEmailHtml } from '@/lib/templates/sanitize';
import { usageLast24h, dailyLimit } from '@/lib/queue/drain';
import { isValidEmail } from '@/lib/quickSend/prepare';
import { readVideo, videoLinkCard, videoSchema } from '@/lib/recruiterSend/video';
import { Prisma } from '@prisma/client';
import { waitUntil } from '@vercel/functions';
import { nudgeStuckSends } from '@/lib/recruiterSend/worker';
import { blastOpenTotals, recipientsPage, withGroupOpens } from '@/lib/recruiterSend/openStats';
import { recruiterCountsByBlast, recruiterMessageCounts } from '@/lib/metrics/recruiter';

/** One recruiter send: everything the page shows (GET), edit a draft (PATCH), delete a draft (DELETE). */
export const dynamic = 'force-dynamic';

export const GET = withErrorHandling(async (req, { params }: { params: { id: string } }) => {
  const session = await requireBlastReader();
  const blast = await loadBlast(session, params.id);
  if (!blast) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const page = Math.max(1, Number(new URL(req.url).searchParams.get('page') ?? '1'));
  const blastOrgId = (await orgOfSend(blast)) ?? session.orgUnitId ?? null;
  // Watchdog: a send that should be moving but isn't gets a fresh run (in the background).
  try { waitUntil(nudgeStuckSends('page').catch(() => 0)); } catch { void nudgeStuckSends('page').catch(() => 0); }

  // Totals come from the whole send, not the capped lists below (groups 500, recruiters 200 a page).
  // Every open number goes through lib/recruiterSend/opens.ts (see openStats.ts): bounced and scanner hits do not count.
  const [messageCounts, openTotals, vocabulary] = await Promise.all([
    // Empty groups (no recruiter left in them) are not messages: a completed send reads 100%, not 67% (REC-07).
    recruiterMessageCounts(blast.id),
    blastOpenTotals(blast),
    recruiterCountsByBlast([blast.id]).then((m) => m.get(blast.id)!),
  ]);
  const stats = {
    messagesSent: messageCounts.sent,
    messagesTotal: messageCounts.total,
    opens: openTotals.opens,
    openedRecruiters: openTotals.openedRecruiters,
  };
  const [statusCounts, recipients, rawGroups, mailboxes, me] = await Promise.all([
    prisma.recruiterBlastRecipient.groupBy({ by: ['status'], where: { blastId: blast.id }, _count: { _all: true } }),
    recipientsPage(blast, page),
    prisma.recruiterBlastGroup.findMany({
      where: { blastId: blast.id },
      orderBy: { seq: 'asc' },
      take: 500,
      select: { id: true, seq: true, status: true, recipientCount: true, fromEmail: true, sentAt: true, openCount: true, firstOpenedAt: true, lastOpenedAt: true, error: true },
    }),
    sendableMailboxes(session, blastOrgId),
    prisma.user.findUnique({ where: { id: session.userId }, select: { emailSignature: true } }),
  ]);
  const groups = await withGroupOpens(rawGroups, blast.mode);
  const [orgOptions, orgRow] = await Promise.all([sendableOrgs(session), blastOrgId ? prisma.orgUnit.findUnique({ where: { id: blastOrgId }, select: { id: true, name: true, domains: true } }) : null]);
  const usage = await Promise.all(mailboxes.map(async (m) => ({ id: m.id, sentLast24h: (await usageLast24h(m.id)).messages })));
  const counts = Object.fromEntries(statusCounts.map((c) => [c.status, c._count._all]));

  return NextResponse.json({
    blast,
    // REPLIED is found by Gmail thread and credited to the round before the reply (lib/metrics/recruiter.ts), not by the address emailed.
    counts: { total: Object.values(counts).reduce((n: number, v) => n + (v as number), 0), ...counts, REPLIED: vocabulary.replied, ACCEPTED: vocabulary.accepted },
    stats,
    recipients,
    page,
    groups,
    mailboxes: mailboxes.map((m) => ({ ...m, sentLast24h: usage.find((u) => u.id === m.id)?.sentLast24h ?? 0, dailyLimit: dailyLimit() })),
    hasSignature: !!me?.emailSignature?.trim(),
    org: orgRow,
    orgOptions,
    followUp: await followUpContext(blast),
    ...(await previewFields(blast)),
  });
});

/**
 * Follow-ups: the earlier email (shown beside the new one) and the chain of rounds. Null for an
 * ordinary send that has no follow-ups; an ordinary send's own follow-ups are listed too.
 */
async function followUpContext(blast: { id: string; parentBlastId: string | null; rootBlastId: string | null; round: number }) {
  const rootId = blast.rootBlastId ?? blast.id;
  const chain = await prisma.recruiterBlast.findMany({
    where: { OR: [{ id: rootId }, { rootBlastId: rootId }] },
    orderBy: [{ round: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, name: true, round: true, status: true, parentBlastId: true, startedAt: true, completedAt: true },
  });
  if (chain.length < 2 && !blast.parentBlastId) return null;
  const parent = blast.parentBlastId
    ? await prisma.recruiterBlast.findUnique({
        where: { id: blast.parentBlastId },
        select: { id: true, name: true, round: true, subject: true, html: true, mode: true, toAddress: true, ccAddresses: true, fromName: true, completedAt: true, startedAt: true },
      })
    : null;
  const sentFrom = parent
    ? await prisma.recruiterBlastGroup.findMany({ where: { blastId: parent.id, status: 'SENT' }, distinct: ['fromEmail'], select: { fromEmail: true } })
    : [];
  return {
    chain: chain.map((c) => ({ ...c, current: c.id === blast.id })),
    parent: parent ? { ...parent, html: sanitizeEmailHtml(parent.html), sentFrom: sentFrom.map((g) => g.fromEmail).filter(Boolean) } : null,
  };
}

const patchSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  mode: z.enum(['BCC', 'INDIVIDUAL']).optional(),
  sendOrder: z.enum(['PARALLEL', 'SEQUENTIAL']).optional(),
  /** Follow-ups: what to do when the mailbox that sent the original is unavailable. */
  onMailboxDown: z.enum(['WAIT', 'FALLBACK']).optional(),
  /** The organisation this send is made as (a Super Admin may pick another; its mailboxes only). */
  orgUnitId: z.string().trim().min(1).max(64).optional(),
  /** Follow-ups: THREAD = reply in the original Gmail thread (same subject) | NEW = an individual new email with its own subject. */
  followUpMode: z.enum(['THREAD', 'NEW']).optional(),
  toAddress: z.string().trim().max(320).nullable().optional(),
  ccAddresses: z.array(z.string().trim().max(320)).max(10).optional(),
  subject: z.string().max(300).optional(),
  body: z.string().max(500_000).optional(),
  format: z.enum(['text', 'html']).optional(),
  includeSignature: z.boolean().optional(),
  fromName: z.string().trim().max(100).nullable().optional(),
  replyTo: z.string().trim().max(320).nullable().optional(),
  // Every mailbox the sender may use (own + opted-in backups); 50 is only a sanity cap.
  accountIds: z.array(z.string()).max(50).optional(),
  attachmentDocumentIds: z.array(z.string()).max(5).optional(),
  groupSize: z.number().int().min(1).max(MAX_GROUP_SIZE).optional(),
  // Not rejected below the minimum: a copy or follow-up of a send whose pause was set lower by hand
  // sends that number on every save, and "Validation failed" lost the whole edit. It is raised to the
  // mode's minimum below (clampGap) instead.
  gapSeconds: z.number().int().min(0).max(3600).optional(),
  /** Repeat guard: skip recruiters emailed in the last N days (0 = off). */
  repeatWindowDays: z.number().int().min(0).max(90).optional(),
  /** Most recruiters per mailbox for this send ({ accountId: number }); 0 / missing = no extra limit. */
  accountLimits: z.record(z.string(), z.number().int().min(0).max(100_000)).optional(),
  /** Only a link video is set here; an attached one comes from …/video after its upload. */
  videoLink: z.object({ url: z.string().max(2000), title: z.string().max(120) }).nullable().optional(),
});

export const PATCH = withErrorHandling(async (req, { params }: { params: { id: string } }) => {
  const session = await requireBlastAdmin();
  const blast = await loadBlast(session, params.id);
  if (!blast) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (blast.status !== 'DRAFT') return NextResponse.json({ error: 'Only a draft can be edited. Use Copy to send it again with changes.' }, { status: 409 });
  const body = patchSchema.parse(await req.json());

  if (body.toAddress && !isValidEmail(body.toAddress)) return NextResponse.json({ error: 'The visible "To" address is not a valid email address.' }, { status: 400 });
  const cc = body.ccAddresses ? [...new Set(body.ccAddresses.map((e) => e.toLowerCase()).filter(Boolean))] : undefined;
  if (cc?.some((e) => !isValidEmail(e))) return NextResponse.json({ error: 'A CC address is not a valid email address.' }, { status: 400 });
  if (body.replyTo && !isValidEmail(body.replyTo)) return NextResponse.json({ error: 'Reply-To is not a valid email address.' }, { status: 400 });
  // Changing the organisation the send is made as: only its mailboxes stay chosen (the others are dropped, never silently kept).
  let sendOrgId = (await orgOfSend(blast)) ?? session.orgUnitId ?? null;
  let accountIdsAfterOrgChange: string[] | undefined;
  if (body.orgUnitId && body.orgUnitId !== sendOrgId) {
    const unit = await resolveSendOrg(session, body.orgUnitId);
    sendOrgId = unit.id;
    const usable = new Set((await sendableMailboxes(session, unit.id)).map((m) => m.id));
    accountIdsAfterOrgChange = (body.accountIds ?? blast.accountIds).filter((id) => usable.has(id));
  }
  if (body.accountIds) {
    const allowed = new Set((await sendableMailboxes(session, sendOrgId)).map((m) => m.id));
    if (body.accountIds.some((id) => !allowed.has(id))) return NextResponse.json({ error: 'You can only send from mailboxes of the organisation this send is made as: your own and teammates’ opted-in backup mailboxes.' }, { status: 400 });
  }
  if (body.attachmentDocumentIds?.length) {
    const ids = [...new Set(body.attachmentDocumentIds)];
    const found = await prisma.documentTemplate.count({ where: { id: { in: ids }, workspaceId: blast.workspaceId, archived: false } });
    if (found !== ids.length) return NextResponse.json({ error: 'Attach PDFs from this workspace’s Documents only.' }, { status: 400 });
  }
  const mode = (body.mode ?? blast.mode) as BlastMode;
  // A reply in the same thread must keep the original subject (Gmail threads only on a matching subject).
  let lockedSubject: string | undefined;
  if (blast.parentBlastId && (body.followUpMode ?? blast.followUpMode) !== 'NEW' && (body.subject !== undefined || body.followUpMode === 'THREAD')) {
    const parent = await prisma.recruiterBlast.findUnique({ where: { id: blast.parentBlastId }, select: { subject: true } });
    if (parent) lockedSubject = followUpSubject(parent.subject);
  }
  const gapSeconds = body.gapSeconds !== undefined || body.mode ? clampGap(mode, body.gapSeconds ?? blast.gapSeconds) : undefined;

  const next = { body: body.body ?? blast.body, format: body.format ?? blast.format, includeSignature: body.includeSignature ?? blast.includeSignature };
  let video = readVideo(blast.video);
  if (body.videoLink !== undefined) {
    if (body.videoLink === null) video = video?.mode === 'link' ? null : video;
    else {
      const parsed = videoSchema.safeParse({ mode: 'link', url: body.videoLink.url.trim(), title: body.videoLink.title.trim() || 'Watch the video' });
      if (!parsed.success) return NextResponse.json({ error: 'The video link must be a full https:// link (Google Drive, YouTube…).' }, { status: 400 });
      video = parsed.data;
    }
  }
  const me = await prisma.user.findUnique({ where: { id: session.userId }, select: { emailSignature: true } });
  const built = buildBody({
    body: next.body,
    format: next.format,
    signature: next.includeSignature && me?.emailSignature?.trim() ? me.emailSignature : null,
    videoCard: video?.mode === 'link' ? videoLinkCard(video.url, video.title) : null,
  });

  const updated = await prisma.recruiterBlast.update({
    where: { id: blast.id },
    data: {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.mode !== undefined ? { mode: body.mode } : {}),
      ...(body.sendOrder !== undefined ? { sendOrder: body.sendOrder } : {}),
      ...(body.onMailboxDown !== undefined ? { onMailboxDown: body.onMailboxDown } : {}),
      ...(body.orgUnitId && sendOrgId ? { orgUnitId: sendOrgId } : {}),
      ...(body.followUpMode !== undefined && blast.parentBlastId ? { followUpMode: body.followUpMode } : {}),
      ...(body.toAddress !== undefined ? { toAddress: body.toAddress || null } : {}),
      ...(lockedSubject !== undefined ? { subject: lockedSubject } : body.subject !== undefined ? { subject: body.subject } : {}),
      ...(body.fromName !== undefined ? { fromName: body.fromName || null } : {}),
      ...(body.replyTo !== undefined ? { replyTo: body.replyTo || null } : {}),
      ...(cc !== undefined ? { ccAddresses: cc } : {}),
      ...(accountIdsAfterOrgChange ? { accountIds: [...new Set(accountIdsAfterOrgChange)] } : body.accountIds !== undefined ? { accountIds: [...new Set(body.accountIds)] } : {}),
      ...(body.attachmentDocumentIds !== undefined ? { attachmentDocumentIds: [...new Set(body.attachmentDocumentIds)] } : {}),
      ...(body.groupSize !== undefined ? { groupSize: body.groupSize } : {}),
      ...(gapSeconds !== undefined ? { gapSeconds } : {}),
      ...(body.repeatWindowDays !== undefined ? { repeatWindowDays: body.repeatWindowDays } : {}),
      ...(body.accountLimits !== undefined ? { accountLimits: Object.fromEntries(Object.entries(body.accountLimits).filter(([, v]) => v > 0)) } : {}),
      ...(body.videoLink !== undefined ? { video: video ? (video as unknown as Prisma.InputJsonValue) : Prisma.JsonNull } : {}),
      body: next.body,
      format: next.format,
      includeSignature: next.includeSignature,
      html: built.html,
      plainText: built.plainText,
    },
  });
  return NextResponse.json({ blast: updated, ...(await previewFields(updated)) });
});

export const DELETE = withErrorHandling(async (_req, { params }: { params: { id: string } }) => {
  const session = await requireBlastAdmin();
  const blast = await loadBlast(session, params.id);
  if (!blast) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (blast.status !== 'DRAFT') return NextResponse.json({ error: 'Only drafts can be deleted; sent ones stay for the record.' }, { status: 409 });
  await prisma.recruiterBlast.delete({ where: { id: blast.id } });
  await audit(session, 'RECRUITER_SEND_DELETE', { targetType: 'RecruiterBlast', targetId: blast.id });
  return NextResponse.json({ ok: true });
});

/** The preview as the first recruiter will see it ({{Column}} filled in for individual copies). */
async function previewFields(blast: Parameters<typeof personalisedPreview>[0]) {
  const p = await personalisedPreview(blast);
  return { previewHtml: sanitizeEmailHtml(p.html), previewSubject: p.subject, previewRecipient: p.recipient };
}
