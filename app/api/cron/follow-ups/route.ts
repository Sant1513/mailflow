import { NextResponse } from 'next/server';
import { cronAuthorised } from '@/lib/cron/auth';
import { prisma } from '@/lib/db/client';
import { SlackClient, dmTarget, esc, mention } from '@/lib/slack/client';
import { appUrl } from '@/lib/campaigns/approvalEmails';

/**
 * §4.3 / §87 follow-up reminders. Runs on a schedule (vercel.json, every
 * 15 min) or by hand with the secret. Every due, incomplete follow-up that
 * has not been reminded yet gets one in-app notification for the
 * conversation's assignee (or owner) and one Slack private message to that
 * person (the alert recipient when they have no Slack id; never the team
 * channel, which only gets the daily and weekly report). `remindedAt`
 * guarantees exactly one reminder per follow-up.
 */
/** Shared header-only, constant-time check (lib/cron/auth.ts). */
const authorised = cronAuthorised;

export async function GET(req: Request) {
  if (!authorised(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const now = new Date();

  const due = await prisma.followUp.findMany({
    where: { completed: false, remindedAt: null, dueDate: { lte: now } },
    take: 100,
    include: {
      conversation: {
        select: {
          id: true, subject: true, recipientEmail: true, organizationId: true, workspaceId: true, assigneeId: true, ownerId: true,
          notifySlackChannelId: true, notifySlackThreadTs: true,
          contact: { select: { name: true } },
        },
      },
    },
  });

  const slack = SlackClient.fromEnv();
  const settingsCache = new Map<string, { slackNotifyFollowUps: boolean } | null>();
  const results: { id: string; inApp: string; slack: string }[] = [];

  for (const f of due) {
    const c = f.conversation;
    const targetUserId = c.assigneeId ?? c.ownerId;
    const target = await prisma.user.findUnique({ where: { id: targetUserId }, select: { id: true, name: true, slackUserId: true } });
    const url = appUrl(`/inbox/${c.id}`);
    const out = { id: f.id, inApp: '', slack: '' };

    try {
      await prisma.notification.create({
        data: { workspaceId: c.workspaceId, userId: targetUserId, type: 'FOLLOW_UP_DUE', title: `Follow-up due: ${c.contact.name || c.recipientEmail}`, body: f.note || c.subject, link: `/inbox/${c.id}` },
      });
      out.inApp = 'SENT';
    } catch (err) {
      out.inApp = `FAILED: ${(err as Error).message}`;
    }

    try {
      if (!settingsCache.has(c.organizationId)) {
        const s = await prisma.integrationSettings.findUnique({ where: { organizationId: c.organizationId }, select: { slackNotifyFollowUps: true } });
        settingsCache.set(c.organizationId, s);
      }
      const s = settingsCache.get(c.organizationId);
      if (!slack) out.slack = 'SKIPPED: no token';
      else if (!s || !s.slackNotifyFollowUps) out.slack = 'SKIPPED: off';
      else {
        const text = `:alarm_clock: ${mention(target?.slackUserId, esc(target?.name ?? 'team'))} — follow-up due for <${url}|${esc(c.subject || '(no subject)')}> with ${esc(c.contact.name || c.recipientEmail)}${f.note ? `\n> ${esc(f.note)}` : ''}`;
        // A private message to the person it is about (the alert recipient when they have no Slack id), never the team channel.
        const to = dmTarget(target?.slackUserId);
        const r = await slack.postMessage({ channel: to, text });
        out.slack = r.ok ? 'SENT' : `FAILED: ${r.error}`;
      }
    } catch (err) {
      out.slack = `FAILED: ${(err as Error).message}`;
    }

    await prisma.followUp.update({ where: { id: f.id }, data: { remindedAt: now } });
    results.push(out);
  }

  return NextResponse.json({ checkedAt: now, reminded: results.length, results });
}
