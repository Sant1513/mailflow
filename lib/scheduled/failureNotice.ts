import { Role, UserStatus } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { appBaseUrl } from '@/lib/app-url';
import { postAlertDm } from '@/lib/notify/system';
import { REPORT_KINDS, type ReportKind, type RunStatus } from '@/lib/scheduled/kinds';
import { markNoticed, type RecordedRun } from '@/lib/scheduled/runHistory';

/**
 * The failure notice (INS-11): a scheduled report that did not go out says so, once per run, where somebody will see it:
 * an in-app notification for every Super Admin (the bell) and a Slack direct message from the MailFlow app. Before this a
 * weekly report skipped for "no recipients" left one log line and nothing on screen. Never throws.
 */
export interface NoticeInput {
  organizationId: string;
  kind: ReportKind;
  period: string;
  status: RunStatus;
  attempts: number;
  error?: string | null;
  email?: string | null;
  slack?: string | null;
}

export function noticeText(n: NoticeInput): { title: string; body: string } {
  const label = REPORT_KINDS[n.kind].label;
  const reason = n.error ?? [n.email, n.slack].filter(Boolean).join(' · ') ?? '';
  const what = n.status === 'PARTIAL' ? 'only partly went out' : n.status === 'SKIPPED' ? 'was not sent' : 'failed';
  return {
    title: `${label} for ${n.period} ${what}`,
    body: `${reason ? `${reason.slice(0, 300)}. ` : ''}${n.status === 'FAILED' || n.status === 'SKIPPED' ? 'MailFlow tries again every 15 minutes while the report is due. ' : ''}See Super Admin → Scheduled reports.`,
  };
}

export async function sendFailureNotice(run: RecordedRun, n: NoticeInput, deps: { dm?: typeof postAlertDm } = {}): Promise<{ inApp: number; slack: string }> {
  const { title, body } = noticeText(n);
  let inApp = 0;
  let slack = 'SKIPPED: not sent';
  try {
    const admins = await prisma.user.findMany({
      where: { organizationId: n.organizationId, role: Role.SUPER_ADMIN, status: UserStatus.ACTIVE },
      select: { id: true, ownedWorkspaces: { select: { id: true }, take: 1 } },
    });
    const data = admins.filter((a) => a.ownedWorkspaces[0]).map((a) => ({ userId: a.id, workspaceId: a.ownedWorkspaces[0]!.id, type: 'REPORT_FAILED', title, body, link: '/admin/scheduled-reports' }));
    if (data.length) inApp = (await prisma.notification.createMany({ data })).count;
  } catch (err) {
    console.error('[scheduled] in-app failure notice failed', err instanceof Error ? err.message : err);
  }
  try {
    slack = await (deps.dm ?? postAlertDm)(`:warning: ${title}\n${body}\n${appBaseUrl()}/admin/scheduled-reports`);
  } catch (err) {
    slack = `FAILED: ${err instanceof Error ? err.message : String(err)}`;
  }
  // Marked even when nobody could be told, so a report retried every 15 minutes does not notify every 15 minutes.
  await markNoticed(run.id);
  return { inApp, slack };
}
