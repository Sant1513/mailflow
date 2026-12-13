import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth/session';
import { prisma } from '@/lib/db/client';
import { withErrorHandling } from '@/lib/api/respond';
import { istDayEndExclusive, istDayStart, istYmd } from '@/lib/dates/istRange';
import { csvCapNotice, csvResponse, toCsv } from '@/lib/export/csv';

/** A report file holds at most this many documents; beyond it the file says "first N of M" (INS-15). */
const EXPORT_ROWS = 50_000;

/** Hours between two moments, one decimal ("0.4", "26.5"); empty when either is missing or out of order. */
function hoursBetween(from: Date | null, to: Date | null): string {
  if (!from || !to || to < from) return '';
  return (Math.round(((to.getTime() - from.getTime()) / 3_600_000) * 10) / 10).toString();
}

export const GET = withErrorHandling(async (req) => {
  const session = await requireSession();
  const workspaceId = session.workspaceId;
  if (!workspaceId) return NextResponse.json({ error: 'No workspace attached.' }, { status: 400 });

  const url = new URL(req.url);
  const now = new Date();
  // India days, the To day in full (the same bounds as /api/reports; UTC midnight cut today off).
  const fromParam = url.searchParams.get('from');
  const toParam = url.searchParams.get('to');
  const from = fromParam ? istDayStart(fromParam) : new Date(now.getTime() - 30 * 86_400_000);
  const to = toParam ? istDayEndExclusive(toParam) : new Date(now.getTime() + 1);
  const statusFilter = url.searchParams.get('status') ?? undefined;

  const where = {
    workspaceId,
    sentAt: { gte: from, lt: to },
    ...(statusFilter ? { status: statusFilter as never } : {}),
  };

  const [total, requests] = await Promise.all([
    prisma.signingRequest.count({ where }),
    prisma.signingRequest.findMany({
      where,
      orderBy: { sentAt: 'desc' },
      take: EXPORT_ROWS,
      select: {
        id: true,
        title: true,
        recipientName: true,
        recipientEmail: true,
        status: true,
        sentAt: true,
        signedAt: true,
        reminderCount: true,
      },
    }),
  ]);

  const body = toCsv(
    ['ID', 'Title', 'Recipient Name', 'Recipient Email', 'Status', 'Sent At (IST)', 'Signed At (IST)', 'Hours to Sign', 'Reminders'],
    requests.map((r) => [r.id, r.title, r.recipientName, r.recipientEmail, r.status, r.sentAt, r.signedAt, hoursBetween(r.sentAt, r.signedAt), r.reminderCount]),
    { notice: csvCapNotice(requests.length, total, 'documents') },
  );
  const partial = requests.length < total;
  return csvResponse(
    body,
    `signing-report-${istYmd(now)}${partial ? `-first-${requests.length}-of-${total}` : ''}.csv`,
    { shown: requests.length, total },
  );
});
