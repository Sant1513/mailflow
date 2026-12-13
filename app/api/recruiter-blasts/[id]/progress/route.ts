import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db/client';
import { withErrorHandling } from '@/lib/api/respond';
import { loadBlastStatus, requireBlastReader } from '@/lib/recruiterSend/access';
import { waitUntil } from '@vercel/functions';
import { nudgeStuckSends } from '@/lib/recruiterSend/worker';
import { blastOpenTotals, withGroupOpens } from '@/lib/recruiterSend/openStats';
import { recruiterCountsByBlast, recruiterMessageCounts } from '@/lib/metrics/recruiter';

export const dynamic = 'force-dynamic';

/**
 * Live progress of one recruiter send, for the open page's poll: status, counts, totals and the
 * groups' state (slim columns), with emails sent per mailbox. No email HTML, preview, recruiter
 * rows or 24-hour mailbox usage: the full GET /api/recruiter-blasts/[id] is loaded again only when
 * the status changes, so a long send costs a small response every 15 s (free-tier data transfer).
 */
export const GET = withErrorHandling(async (_req, { params }: { params: { id: string } }) => {
  const session = await requireBlastReader();
  const blast = await loadBlastStatus(session, params.id);
  if (!blast) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  // Same watchdog as the full GET: a send that should be moving but isn't gets a fresh run.
  try { waitUntil(nudgeStuckSends('page').catch(() => 0)); } catch { void nudgeStuckSends('page').catch(() => 0); }

  const [statusCounts, vocabulary, groupTotals, messageCounts, openTotals, rawGroups, sentLast10Min] = await Promise.all([
    prisma.recruiterBlastRecipient.groupBy({ by: ['status'], where: { blastId: blast.id }, _count: { _all: true } }),
    recruiterCountsByBlast([blast.id]).then((m) => m.get(blast.id)!),
    prisma.recruiterBlastGroup.groupBy({ by: ['status'], where: { blastId: blast.id }, _count: { _all: true } }),
    // Empty groups are not messages (REC-07): a completed send reads 100%.
    recruiterMessageCounts(blast.id),
    blastOpenTotals(blast),
    prisma.recruiterBlastGroup.findMany({
      where: { blastId: blast.id },
      orderBy: { seq: 'asc' },
      take: 500,
      select: { id: true, seq: true, status: true, recipientCount: true, fromEmail: true, sentAt: true, openCount: true, firstOpenedAt: true, lastOpenedAt: true, error: true },
    }),
    // How fast it is really going: emails out in the last 10 minutes (the page turns this into time left).
    prisma.recruiterBlastGroup.count({ where: { blastId: blast.id, status: 'SENT', sentAt: { gte: new Date(Date.now() - 10 * 60_000) } } }),
  ]);
  const counts = Object.fromEntries(statusCounts.map((c) => [c.status, c._count._all]));
  // The same open rule as the full GET (lib/recruiterSend/opens.ts): bounced and scanner hits are not opens.
  const groups = await withGroupOpens(rawGroups, blast.mode);
  const sentByMailbox: Record<string, number> = {};
  for (const g of groups) if (g.status === 'SENT' && g.fromEmail) sentByMailbox[g.fromEmail] = (sentByMailbox[g.fromEmail] ?? 0) + 1;

  return NextResponse.json({
    blast: { id: blast.id, status: blast.status, scheduledAt: blast.scheduledAt, startedAt: blast.startedAt, completedAt: blast.completedAt, updatedAt: blast.updatedAt, runOn: blast.runOn, runOnChangedAt: blast.runOnChangedAt, note: blast.note },
    counts: { total: Object.values(counts).reduce((n: number, v) => n + (v as number), 0), ...counts, REPLIED: vocabulary.replied, REPLIED_OTHER_ADDRESS: vocabulary.repliedFromOtherAddress, ACCEPTED: vocabulary.accepted },
    stats: {
      messagesSent: messageCounts.sent,
      messagesTotal: messageCounts.total,
      opens: openTotals.opens,
      openedRecruiters: openTotals.openedRecruiters,
    },
    // For the page's time left: pending emails and the last 10 minutes' pace.
    pace: { sentLast10Min, remaining: groupTotals.find((g) => g.status === 'PENDING')?._count._all ?? 0 },
    groups,
    sentByMailbox,
  });
});
