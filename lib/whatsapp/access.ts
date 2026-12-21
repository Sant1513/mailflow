import { Role } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { ForbiddenError, requireSession, type AppSession } from '@/lib/auth/session';
import { audit } from '@/lib/audit/log';
import { WhatsAppError } from '@/lib/whatsapp/errors';

/**
 * Who may use WhatsApp Sender (docs/whatsapp-sender/DESIGN.md, 7.5): a Super Admin always; an Admin or Operator only when a Super Admin
 * switched it on for them on the Users page (WhatsAppAccess); a Viewer never. Off by default for everyone else, so nobody gets it by accident.
 * Every page and API route asks here: a hidden menu is not protection.
 */
export async function hasWhatsAppAccess(user: { userId: string; role: string; status?: string }): Promise<boolean> {
  if (user.status && user.status !== 'ACTIVE') return false;
  if (user.role === Role.SUPER_ADMIN) return true;
  if (user.role === Role.VIEWER) return false;
  const row = await prisma.whatsAppAccess.findUnique({ where: { userId: user.userId }, select: { id: true } });
  return !!row;
}

/** Reading (lists, one send, previews): anyone with access, also while a Super Admin views another workspace. */
export async function requireWhatsApp(): Promise<AppSession> {
  const session = await requireSession();
  if (!(await hasWhatsAppAccess(session))) throw new ForbiddenError('WhatsApp Sender is not switched on for you. Ask a Super Admin.');
  if (!session.workspaceId) throw new ForbiddenError('No workspace on your account.');
  return session;
}

/** Changing things (campaigns, sends, tests): access, and not while viewing as another user. */
export async function requireWhatsAppWriter(): Promise<AppSession> {
  const session = await requireWhatsApp();
  if (session.viewingAs) throw new ForbiddenError('Read-only while viewing as another user.');
  return session;
}

/** Setup (the key, rates, the webhook, the opt-out list): Super Admin only, because the key can spend money. */
export async function requireWhatsAppSetup(): Promise<AppSession> {
  const session = await requireSession();
  if (session.role !== Role.SUPER_ADMIN) throw new ForbiddenError('Only a Super Admin can change the WhatsApp setup.');
  if (session.viewingAs) throw new ForbiddenError('Read-only while viewing as another user.');
  return session;
}

/**
 * Which sends a person sees: their own workspace's; a Super Admin sees the whole company (unless viewing as one workspace).
 * Used as the `where` of every list, count and look-up.
 */
export function sendScope(session: AppSession): { organizationId: string; workspaceId?: string } {
  const wide = session.role === Role.SUPER_ADMIN && !session.viewingAs;
  return { organizationId: session.organizationId, ...(wide ? {} : { workspaceId: session.workspaceId! }) };
}

/**
 * Super Admin's switch on the Users page: gives an Admin or Operator WhatsApp Sender, or takes it away. Audited. A Super Admin always has it and a
 * Viewer never can, so neither is switchable.
 */
export async function setWhatsAppAccess(session: AppSession, userId: string, enabled: boolean): Promise<{ enabled: boolean }> {
  const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, organizationId: true, role: true, email: true } });
  if (!target || target.organizationId !== session.organizationId) throw new WhatsAppError('Not found', 404);
  if (target.role === Role.SUPER_ADMIN) throw new WhatsAppError('A Super Admin always has WhatsApp Sender.', 409);
  if (target.role === Role.VIEWER) throw new WhatsAppError('A Viewer cannot use WhatsApp Sender. Change the role first.', 409);
  if (enabled) {
    await prisma.whatsAppAccess.upsert({ where: { userId }, update: {}, create: { organizationId: session.organizationId, userId, grantedById: session.userId } });
  } else {
    await prisma.whatsAppAccess.deleteMany({ where: { userId } });
  }
  await audit(session, enabled ? 'WHATSAPP_ACCESS_GRANTED' : 'WHATSAPP_ACCESS_REVOKED', { targetType: 'User', targetId: userId, metadata: { role: target.role } });
  return { enabled };
}

/** Who has it switched on, for the Users page. */
export async function whatsAppAccessIds(organizationId: string): Promise<Set<string>> {
  const rows = await prisma.whatsAppAccess.findMany({ where: { organizationId }, select: { userId: true } });
  return new Set(rows.map((r) => r.userId));
}
