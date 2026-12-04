import { NextResponse } from 'next/server';
import { Role } from '@prisma/client';
import { requireRole } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { ledgerOptions, ledgerReport, parseLedgerFilters } from '@/lib/analytics/sendLedger';
import { dailyLimit, usageLast24h } from '@/lib/queue/drain';

/**
 * Super Admin → Organization → "Everything sent": every email from every workspace, by type,
 * user and mailbox (lib/analytics/sendLedger.ts), with the filters in the query string:
 *   days=7|30|90 or from=YYYY-MM-DD&to=YYYY-MM-DD (IST days, inclusive)
 *   workspace=, user=, mailbox=, type= (comma-separated), status=SENT|FAILED, borrowed=1
 * The individual emails behind each number are listed by GET /api/drill (kind=ledger…).
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export const GET = withErrorHandling(async (req) => {
  const session = await requireRole([Role.SUPER_ADMIN]);
  const q = new URL(req.url).searchParams;
  const filter = parseLedgerFilters(q, session.organizationId);

  const [report, options] = await Promise.all([ledgerReport(filter, { withOpens: true }), ledgerOptions(session.organizationId)]);
  // Today's use of each mailbox in the table, against Google's daily limit.
  const usage = await Promise.all(report.byMailbox.slice(0, 40).map(async (m) => ({ id: m.accountId, last24h: (await usageLast24h(m.accountId)).messages })));
  return NextResponse.json({
    from: filter.from.toISOString(),
    to: filter.to.toISOString(),
    report: { ...report, byMailbox: report.byMailbox.map((m) => ({ ...m, last24h: usage.find((u) => u.id === m.accountId)?.last24h ?? null, dailyLimit: dailyLimit() })) },
    options,
  });
});
