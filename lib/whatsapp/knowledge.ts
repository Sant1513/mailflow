import { prisma } from '@/lib/db/client';
import type { EarlierSend, Knowledge, PreparedRow } from '@/lib/whatsapp/check';

/**
 * What the database already knows about the numbers in a paste (docs/whatsapp-sender/DESIGN.md, 8.4 and 8.5):
 * who opted out, who got this exact message before, who got the same campaign lately. Feeds decideRows (lib/whatsapp/check.ts), both at the
 * check step and again right before each message is sent.
 *
 * "Went" counts every state where a message may be out: handed over, delivered, read, being sent, or check-needed. A failed row did not go.
 * Tests never count: a test of a campaign must not block the real send.
 */
export const WENT = ['SENDING', 'ACCEPTED', 'DELIVERED', 'READ', 'UNCERTAIN'];

const CHUNK = 2000;
const chunks = <T,>(a: T[], n = CHUNK): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
};

export async function loadKnowledge(
  organizationId: string,
  prepared: PreparedRow[],
  opts: { excludeSendId?: string; sendAgain?: Set<number>; now?: Date } = {},
): Promise<Knowledge> {
  const live = prepared.filter((p) => !p.early && p.phone?.ok);
  const phones = [...new Set(live.map((p) => (p.phone as { e164: string }).e164))];
  const hashes = [...new Set(live.map((p) => p.hash!))];
  const optedOut = new Set<string>();
  const sameMessage = new Map<string, EarlierSend>();
  const sameCampaign = new Map<string, EarlierSend>();
  const notThis = opts.excludeSendId ? { id: { not: opts.excludeSendId } } : {};

  for (const ph of chunks(phones)) {
    const out = await prisma.whatsAppOptOut.findMany({ where: { organizationId, phoneE164: { in: ph } }, select: { phoneE164: true } });
    for (const o of out) optedOut.add(o.phoneE164);

    // The exact same final text to the same number, in any earlier send that is not a test.
    const same = await prisma.whatsAppRecipient.findMany({
      where: { organizationId, phoneE164: { in: ph }, textHash: { in: hashes }, status: { in: WENT }, send: { isTest: false, ...notThis } },
      select: { phoneE164: true, textHash: true, acceptedAt: true, claimedAt: true, createdAt: true, renderedText: true, send: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    for (const r of same) {
      const key = `${r.phoneE164}:${r.textHash}`;
      if (!sameMessage.has(key)) sameMessage.set(key, { sendName: r.send.name, at: r.acceptedAt ?? r.claimedAt ?? r.createdAt, text: r.renderedText });
    }
  }

  // The same campaign earlier, with any text, only for campaigns that ask for the notice (repeatDays > 0).
  const noticeCampaigns = new Map<string, number>();
  for (const p of live) if (p.campaign!.repeatDays > 0) noticeCampaigns.set(p.campaign!.id, p.campaign!.repeatDays);
  if (noticeCampaigns.size) {
    const widest = Math.max(...noticeCampaigns.values());
    const since = new Date((opts.now ?? new Date()).getTime() - widest * 86_400_000);
    for (const ph of chunks(phones)) {
      const rows = await prisma.whatsAppRecipient.findMany({
        where: { organizationId, phoneE164: { in: ph }, campaignId: { in: [...noticeCampaigns.keys()] }, status: { in: WENT }, createdAt: { gte: since }, send: { isTest: false, ...notThis } },
        select: { phoneE164: true, campaignId: true, acceptedAt: true, claimedAt: true, createdAt: true, send: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
      });
      for (const r of rows) {
        const key = `${r.phoneE164}:${r.campaignId}`;
        if (!sameCampaign.has(key)) sameCampaign.set(key, { sendName: r.send.name, at: r.acceptedAt ?? r.claimedAt ?? r.createdAt });
      }
    }
  }

  return { optedOut, sameMessage, sameCampaign, sendAgain: opts.sendAgain, now: opts.now };
}
