import { NextResponse } from 'next/server';
import { pageInfo, parsePaging } from '@/lib/api/paging';
import { prisma } from '@/lib/db/client';
import { withErrorHandling } from '@/lib/api/respond';
import { audit } from '@/lib/audit/log';
import { requireBlastAdmin, sendableMailboxes, requireBlastReader } from '@/lib/recruiterSend/access';
import { resolveSendOrg } from '@/lib/orgs/units';
import { waitUntil } from '@vercel/functions';
import { nudgeStuckSends } from '@/lib/recruiterSend/worker';
import { getRecruiterRepeatDays } from '@/lib/settings/org';
import { DEFAULT_GAP } from '@/lib/recruiterSend/core';
import { blastsOpenTotals } from '@/lib/recruiterSend/openStats';
import { recruiterCountsByBlast, type RecruiterCounts } from '@/lib/metrics/recruiter';

/** Mail → Recruiter Bulk Send: the list of sends (GET) and a new draft (POST). Admins only. */
export const dynamic = 'force-dynamic';

export const GET = withErrorHandling(async (req) => {
  const session = await requireBlastReader();
  // Watchdog: a send that should be moving but isn't gets a fresh run (in the background).
  try { waitUntil(nudgeStuckSends('page').catch(() => 0)); } catch { void nudgeStuckSends('page').catch(() => 0); }
  const paging = parsePaging(new URL(req.url).searchParams, { pageSize: 25 });
  // Follow-ups live in their own tab (Recruiter Follow-up), not in this list.
  const where = { organizationId: session.organizationId, parentBlastId: null, ...(session.role === 'SUPER_ADMIN' ? {} : { workspaceId: session.workspaceId! }) };
  const total = await prisma.recruiterBlast.count({ where });
  const blasts = await prisma.recruiterBlast.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    skip: paging.skip,
    take: paging.take,
    select: { id: true, name: true, mode: true, status: true, subject: true, createdAt: true, startedAt: true, completedAt: true, scheduledAt: true, note: true },
  });
  const ids = blasts.map((b) => b.id);
  // Opens are tracked per recruiter only in individual-copy sends; a BCC group has one message for many people, so there is nothing to count.
  // Counted by lib/recruiterSend/opens.ts like everywhere else: bounced and scanner hits are not opens.
  const [recipientCounts, groupStats, openTotals, vocabulary] = ids.length
    ? await Promise.all([
        prisma.recruiterBlastRecipient.groupBy({ by: ['blastId', 'status'], where: { blastId: { in: ids } }, _count: { _all: true } }),
        prisma.recruiterBlastGroup.groupBy({ by: ['blastId'], where: { blastId: { in: ids }, status: 'SENT', recipientCount: { gt: 0 } }, _count: { _all: true } }),
        blastsOpenTotals(blasts),
        // Accepted / Delivered so far / Bounced / Skipped and thread-based replies: one definition for every Recruiter screen (lib/metrics/recruiter.ts).
        recruiterCountsByBlast(ids),
      ])
    : [[], [], new Map<string, { opens: number; openedRecruiters: number }>(), new Map<string, RecruiterCounts>()];
  return NextResponse.json({
    ...pageInfo(total, paging),
    blasts: blasts.map((b) => {
      const counts = Object.fromEntries(recipientCounts.filter((c) => c.blastId === b.id).map((c) => [c.status, c._count._all]));
      const g = groupStats.find((x) => x.blastId === b.id);
      return {
        ...b,
        recipients: Object.values(counts).reduce((n: number, v) => n + (v as number), 0),
        sent: counts.SENT ?? 0,
        skipped: (counts.SKIPPED ?? 0) + (counts.FAILED ?? 0),
        messagesSent: g?._count._all ?? 0,
        // The vocabulary: accepted = delivered so far + bounced; replies found by Gmail thread, credited to the round before the reply.
        accepted: vocabulary.get(b.id)?.accepted ?? 0,
        delivered: vocabulary.get(b.id)?.delivered ?? 0,
        bounced: vocabulary.get(b.id)?.bounced ?? 0,
        failed: vocabulary.get(b.id)?.failed ?? 0,
        waiting: vocabulary.get(b.id)?.waiting ?? 0,
        replied: vocabulary.get(b.id)?.replied ?? 0,
        repliedFromOtherAddress: vocabulary.get(b.id)?.repliedFromOtherAddress ?? 0,
        opens: openTotals.get(b.id)?.opens ?? 0,
        openedRecruiters: b.mode === 'INDIVIDUAL' ? openTotals.get(b.id)?.openedRecruiters ?? 0 : null,
      };
    }),
  });
});

export const POST = withErrorHandling(async (req) => {
  const session = await requireBlastAdmin();
  // The organisation this send is made as (default: the admin's own). Its mailboxes only.
  const requested = (await req.json().catch(() => ({})) as { orgUnitId?: string | null }).orgUnitId ?? null;
  const sendOrg = await resolveSendOrg(session, requested);
  const mailboxes = await sendableMailboxes(session, sendOrg.id);
  const own = mailboxes.find((m) => m.own);
  const repeatWindowDays = await getRecruiterRepeatDays(session.organizationId);
  const blast = await prisma.recruiterBlast.create({
    data: {
      organizationId: session.organizationId,
      orgUnitId: sendOrg.id,
      workspaceId: session.workspaceId!,
      createdById: session.userId,
      name: `Recruiter send · ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}`,
      mode: 'BCC',
      subject: '',
      html: '',
      plainText: '',
      body: '',
      accountIds: own ? [own.id] : [],
      gapSeconds: DEFAULT_GAP.BCC,
      repeatWindowDays,
    },
  });
  await audit(session, 'RECRUITER_SEND_CREATE', { targetType: 'RecruiterBlast', targetId: blast.id });
  return NextResponse.json({ id: blast.id });
});
