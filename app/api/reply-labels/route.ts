import { NextResponse } from 'next/server';
import { Role } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { requireRole } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { teamScope } from '@/lib/conversations/access';
import { HIGH_STAKES, UNSURE_BELOW, accuracyRows } from '@/lib/ai/intentFix';

/**
 * How accurate the AI's reply labels are, from the checks people made on the conversation page (lib/ai/intentFix.ts), plus a short list of
 * replies worth a look: the rare, high-stakes labels and the ones the AI was unsure about, none of them checked yet. Admins see their team,
 * a Super Admin the whole company.
 */
export const dynamic = 'force-dynamic';

const DEFAULT_DAYS = 90;
const LIST = 15;

export const GET = withErrorHandling(async (req) => {
  const session = await requireRole([Role.SUPER_ADMIN, Role.ADMIN]);
  const conversation = teamScope(session);
  if (!conversation) return NextResponse.json({ error: 'Only admins with a team can see this.' }, { status: 403 });
  const days = Math.min(365, Math.max(7, Math.floor(Number(new URL(req.url).searchParams.get('days') ?? DEFAULT_DAYS)) || DEFAULT_DAYS));
  const since = new Date(Date.now() - days * 86_400_000);
  const base = { direction: 'INBOUND' as const, aiIntent: { not: null }, createdAt: { gte: since }, conversation };

  const [totals, reviewed, unsure, check] = await Promise.all([
    prisma.conversationMessage.groupBy({ by: ['aiIntent'], where: base, _count: { _all: true } }),
    prisma.conversationMessage.groupBy({ by: ['aiIntent', 'aiIntentFixed'], where: { ...base, aiIntentFixed: { not: null } }, _count: { _all: true } }),
    prisma.conversationMessage.groupBy({ by: ['aiIntent'], where: { ...base, aiIntentFixed: null, aiIntentConfidence: { lt: UNSURE_BELOW } }, _count: { _all: true } }),
    prisma.conversationMessage.findMany({
      where: { ...base, aiIntentFixed: null, OR: [{ aiIntent: { in: HIGH_STAKES } }, { aiIntentConfidence: { lt: UNSURE_BELOW } }] },
      orderBy: { createdAt: 'desc' },
      take: LIST,
      select: { id: true, conversationId: true, senderEmail: true, subject: true, snippet: true, aiIntent: true, aiIntentConfidence: true, createdAt: true },
    }),
  ]);

  return NextResponse.json({
    days,
    rows: accuracyRows({
      totals: totals.map((t) => ({ key: t.aiIntent!, n: t._count._all })),
      reviewed: reviewed.map((r) => ({ ai: r.aiIntent!, fixed: r.aiIntentFixed!, n: r._count._all })),
      unsure: unsure.map((u) => ({ key: u.aiIntent!, n: u._count._all })),
    }),
    check: check.map((m) => ({ ...m, snippet: (m.snippet ?? '').slice(0, 200) })),
  });
});
