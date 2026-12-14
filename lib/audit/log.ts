import { prisma } from '@/lib/db/client';
import type { AppSession } from '@/lib/auth/session';
import { clientIpFrom } from '@/lib/audit/clientIp';

/** The caller's address from the request this runs in; null from a cron, script or test (no request). */
async function currentIp(): Promise<string | null> {
  try {
    const { headers } = await import('next/headers');
    const h = headers();
    return clientIpFrom((name) => h.get(name));
  } catch {
    return null;
  }
}

/**
 * Central audit writer — see spec §95 for the full list of actions that
 * must be audited. Call this from the route handler right after the
 * mutation succeeds (or the admin read happens), never speculatively.
 */
export async function audit(
  session: AppSession | { organizationId: string; userId?: string },
  action: string,
  opts?: { targetType?: string; targetId?: string; metadata?: Record<string, unknown> }
) {
  // ADM-15: the ip column existed but was never filled (0 of 3,190 rows).
  const ip = await currentIp();
  await prisma.auditLog.create({
    data: {
      ip,
      organizationId: session.organizationId,
      actorId: 'userId' in session ? session.userId ?? null : null,
      action,
      targetType: opts?.targetType,
      targetId: opts?.targetId,
      metadata: opts?.metadata as any,
    },
  });
}
