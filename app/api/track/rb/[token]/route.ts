import { NextResponse, type NextRequest } from 'next/server';
import { prisma } from '@/lib/db/client';
import { automatedReason, OPEN_SESSION_GAP_MS } from '@/lib/email/botDetect';
import { readOpenToken } from '@/lib/recruiterSend/core';

/**
 * Open pixel for Recruiter Bulk Send (separate from campaign tracking). Opens are per Gmail
 * message: a BCC group (every recruiter in it shares the image, so it can't say who) or an
 * individual copy (one recruiter).
 *
 * Every hit is stored whole (RecruiterBlastOpenEvent: time, address, browser, counted or not and
 * why). Only a hit that is a reading moves the counters: not a scanner or Apple Mail Privacy
 * Protection (lib/email/botDetect.ts), not within a minute of sending, not a repeat view within
 * 30 minutes of the last counted one, and not on an email that already bounced. What the pages
 * show is then worked out by lib/recruiterSend/opens.ts, the same for old and new emails.
 */
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

export async function GET(req: NextRequest, { params }: { params: { token: string } }) {
  const groupId = readOpenToken(params.token);
  if (groupId) {
    try {
      const group = await prisma.recruiterBlastGroup.findUnique({ where: { id: groupId }, select: { id: true, blastId: true, sentAt: true, status: true, blast: { select: { mode: true } } } });
      if (group && group.status === 'SENT') {
        const now = new Date();
        const userAgent = req.headers.get('user-agent');
        const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || null;
        const individual = group.blast.mode === 'INDIVIDUAL';
        let reason = automatedReason({ type: 'OPEN', userAgent, sentAt: group.sentAt, at: now });
        if (!reason && individual) {
          const to = await prisma.recruiterBlastRecipient.findFirst({ where: { groupId: group.id }, select: { status: true } });
          if (to && to.status !== 'SENT') reason = 'the email did not reach the recruiter';
        }
        if (!reason) {
          // One atomic step, so two hits arriving together (a scanner's double fetch) count once.
          const since = new Date(now.getTime() - OPEN_SESSION_GAP_MS);
          const moved = await prisma.recruiterBlastGroup.updateMany({
            where: { id: group.id, OR: [{ lastOpenedAt: null }, { lastOpenedAt: { lt: since } }] },
            data: { openCount: { increment: 1 }, lastOpenedAt: now },
          });
          if (moved.count === 0) reason = 'repeat view within 30 minutes';
          else {
            await prisma.recruiterBlastGroup.updateMany({ where: { id: group.id, firstOpenedAt: null }, data: { firstOpenedAt: now } });
            if (individual) {
              await prisma.recruiterBlastRecipient.updateMany({ where: { groupId: group.id }, data: { openCount: { increment: 1 } } });
              await prisma.recruiterBlastRecipient.updateMany({ where: { groupId: group.id, openedAt: null }, data: { openedAt: now } });
            }
          }
        }
        await prisma.recruiterBlastOpenEvent.create({
          data: { blastId: group.blastId, groupId: group.id, at: now, ip, userAgent: userAgent?.slice(0, 400) ?? null, counted: !reason, reason },
        });
      }
    } catch {
      /* tracking is best effort */
    }
  }
  return new NextResponse(new Uint8Array(PIXEL), {
    headers: { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate', Pragma: 'no-cache', Expires: '0' },
  });
}
