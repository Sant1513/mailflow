import { Role, type Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';

/**
 * Whether replies are actually being read from the mailboxes (shown to admins on the inbox's Team replies view).
 *
 * A mailbox that is not synced, or that MailFlow can no longer read, fails silently: its replies are just never there. 20+
 * mailboxes that Recruiter sends go out from sat unsynced for weeks before anyone noticed (2026-12-01). This says so:
 *   lagging     connected, but neither the inbox sync nor the reply scan has read it for more than LAG_MS (or ever)
 *   unreadable  disconnected or expired, and it has carried sends, so replies sent to it cannot be read until it reconnects
 */
export const LAG_MS = 3 * 3_600_000;

export interface ReplySyncHealth {
  /** Connected mailboxes in the admin's scope. */
  mailboxes: number;
  lagging: { email: string; minutes: number | null }[];
  unreadable: { email: string; status: string }[];
}

/** Which mailboxes an admin is answerable for: Super Admin the whole company, Admin their organisation unit. */
export function accountScope(session: { organizationId: string; role: Role; orgUnitId?: string | null }): Prisma.EmailProviderAccountWhereInput | null {
  if (session.role === Role.SUPER_ADMIN) return { organizationId: session.organizationId };
  if (session.role === Role.ADMIN && session.orgUnitId) return { organizationId: session.organizationId, workspace: { orgUnitId: session.orgUnitId } };
  return null;
}

/** Pure part: which of these connected mailboxes are behind. */
export function laggingMailboxes(rows: { emailAddress: string; lastSyncAt: Date | null; replyScanAt?: Date | null }[], now: number, lagMs = LAG_MS): ReplySyncHealth['lagging'] {
  // Read lately by either reader (the history sync or the reply scan) counts.
  const lastRead = (r: { lastSyncAt: Date | null; replyScanAt?: Date | null }) => Math.max(r.lastSyncAt?.getTime() ?? 0, r.replyScanAt?.getTime() ?? 0) || null;
  return rows
    .filter((r) => { const t = lastRead(r); return t === null || now - t > lagMs; })
    .map((r) => { const t = lastRead(r); return { email: r.emailAddress, minutes: t === null ? null : Math.round((now - t) / 60_000) }; })
    .sort((a, b) => (b.minutes ?? Infinity) - (a.minutes ?? Infinity));
}

export async function replySyncHealth(scope: Prisma.EmailProviderAccountWhereInput, now = Date.now()): Promise<ReplySyncHealth> {
  const connected = await prisma.emailProviderAccount.findMany({
    where: { AND: [scope, { status: 'CONNECTED', refreshTokenEnc: { not: null } }] },
    select: { emailAddress: true, lastSyncAt: true, replyScanAt: true },
  });
  const others = await prisma.emailProviderAccount.findMany({
    where: { AND: [scope, { OR: [{ status: { not: 'CONNECTED' } }, { refreshTokenEnc: null }] }] },
    select: { id: true, emailAddress: true, status: true },
  });
  let unreadable: ReplySyncHealth['unreadable'] = [];
  if (others.length) {
    // Only those that have carried sends: a mailbox that never sent anything has no replies to lose.
    const used = await prisma.recruiterBlastGroup.groupBy({ by: ['accountId'], where: { accountId: { in: others.map((o) => o.id) }, status: 'SENT' } });
    const usedIds = new Set(used.map((u) => u.accountId));
    const jobs = await prisma.emailJob.groupBy({ by: ['emailProviderAccountId'], where: { emailProviderAccountId: { in: others.map((o) => o.id).filter((id) => !usedIds.has(id)) }, sentAt: { not: null } } });
    for (const j of jobs) if (j.emailProviderAccountId) usedIds.add(j.emailProviderAccountId);
    unreadable = others.filter((o) => usedIds.has(o.id)).map((o) => ({ email: o.emailAddress, status: o.status }));
  }
  return { mailboxes: connected.length, lagging: laggingMailboxes(connected, now), unreadable };
}
