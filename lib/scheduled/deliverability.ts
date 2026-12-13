import { appBaseUrl } from '@/lib/app-url';
import { replySyncHealth } from '@/lib/gmail/health';
import { systemEmailShell } from '@/lib/notify/system';
import { CHANNEL_LABEL, OUTREACH_CHANNELS, outreachFunnel, type FunnelCounts, type OutreachChannel } from '@/lib/outreach/definitions';
import { outreachBreakdown, outreachWhy } from '@/lib/outreach/levels';
import type { AlertSpec } from '@/lib/scheduled/runAlert';
import type { OrgSettings } from '@/lib/settings/org-schema';
import { escapeHtml } from '@/lib/templates/variables';

/**
 * The deliverability digest (INS-10): the bounce and unsubscribe numbers nobody was told about (a 13,168-bounce day on 20 Nov was
 * invisible), per channel and per mailbox, with every mailbox over the line flagged. Computed by the Outreach report's own functions
 * (lib/outreach), so a number here is the number there.
 *
 *   window      the last 7 days, compared with the 7 before
 *   flagged     a mailbox with at least `minSends` emails in the window and `bounceFlagPct` or more of them bounced (the "rest this
 *               mailbox" band of package D's thresholds: 10% on 30 sends)
 *   reputation  policy and spam blocks are `REPUTATION_SHARE_PCT` or more of the bounces: a reputation problem, not a dirty list
 *   when        sent when something is flagged; on Mondays always (a weekly summary), unless nothing was sent at all
 */
export const REPUTATION_SHARE_PCT = 10;
const REPUTATION_CATEGORIES = ['POLICY_BLOCK', 'SPAM_BLOCK'];
const MIN_BOUNCES_FOR_REPUTATION = 10;
const DAY = 86_400_000;

export interface ChannelLine {
  channel: OutreachChannel;
  label: string;
  sent: number;
  delivered: number;
  bounced: number;
  unsubscribed: number;
  bouncePct: number | null;
  previousBouncePct: number | null;
}

export interface MailboxLine {
  id: string;
  email: string;
  sent: number;
  bounced: number;
  pct: number | null;
  flagged: boolean;
}

export interface DeliverabilityData {
  from: Date;
  to: Date;
  channels: ChannelLine[];
  mailboxes: MailboxLine[];
  flagged: MailboxLine[];
  reasons: { key: string; label: string; count: number; sharePct: number }[];
  reputationPct: number | null;
  reputationFlag: boolean;
  /** Mailboxes that sent mail and can no longer be read or used. */
  broken: { email: string; status: string }[];
  bounceFlagPct: number;
  minSends: number;
}

const pct1 = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
const fmt = (n: number) => n.toLocaleString('en-IN');
const show = (p: number | null) => (p === null ? '—' : `${p}%`);

export async function collectDeliverability(organizationId: string, settings: OrgSettings, now: Date = new Date()): Promise<DeliverabilityData> {
  const { bounceFlagPct, minSends } = settings.alerts.deliverabilityDigest;
  const scope = { organizationId };
  const win = { from: new Date(now.getTime() - 7 * DAY), to: now };
  const before = { from: new Date(now.getTime() - 14 * DAY), to: win.from };
  const [funnel, previous, byMailbox, why, health] = await Promise.all([
    outreachFunnel(scope, win),
    outreachFunnel(scope, before),
    outreachBreakdown(scope, win, {}, 'mailbox', 100, 'bounced'),
    outreachWhy(scope, win, {}),
    replySyncHealth({ organizationId }, now.getTime()),
  ]);
  const channels: ChannelLine[] = OUTREACH_CHANNELS.map((channel) => {
    const f: FunnelCounts = funnel[channel];
    const p: FunnelCounts = previous[channel];
    return { channel, label: CHANNEL_LABEL[channel], sent: f.sent, delivered: f.delivered, bounced: f.bounced, unsubscribed: f.unsubscribed, bouncePct: pct1(f.bounced, f.sent), previousBouncePct: pct1(p.bounced, p.sent) };
  });
  const rows = [...byMailbox.rows, ...(byMailbox.other ? [byMailbox.other] : [])].filter((r) => r.key !== '' && r.key !== null);
  const mailboxes: MailboxLine[] = rows.map((r) => ({ id: r.key!, email: r.label, sent: r.sent, bounced: r.bounced, pct: pct1(r.bounced, r.sent), flagged: r.sent >= minSends && r.bounced / r.sent >= bounceFlagPct / 100 }));
  mailboxes.sort((a, b) => Number(b.flagged) - Number(a.flagged) || (b.pct ?? -1) - (a.pct ?? -1) || b.sent - a.sent);
  const reasons = why.rows.map((r) => ({ key: r.key, label: r.label, count: r.count, sharePct: pct1(r.count, why.total) ?? 0 }));
  const reputationCount = why.rows.filter((r) => REPUTATION_CATEGORIES.includes(r.key)).reduce((s, r) => s + r.count, 0);
  const reputationPct = pct1(reputationCount, why.total);
  return {
    from: win.from, to: win.to, channels, mailboxes, flagged: mailboxes.filter((m) => m.flagged), reasons, reputationPct,
    reputationFlag: why.total >= MIN_BOUNCES_FOR_REPUTATION && reputationPct !== null && reputationPct >= REPUTATION_SHARE_PCT,
    broken: health.unreadable, bounceFlagPct, minSends,
  };
}

const istWeekday = (d: Date) => new Date(d.getTime() + 330 * 60_000).getUTCDay();
const IST_DAY = (d: Date) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

export function shouldSendDeliverability(d: DeliverabilityData, now: Date): boolean {
  if (d.flagged.length > 0 || d.reputationFlag) return true;
  const sentAnything = d.channels.some((c) => c.sent > 0);
  return istWeekday(now) === 1 && sentAnything;
}

export function renderDeliverability(d: DeliverabilityData, now: Date): { subject: string; html: string; slackText: string } {
  const base = appBaseUrl();
  const flagged = d.flagged.length;
  const subject = flagged
    ? `Deliverability · ${flagged} mailbox${flagged === 1 ? '' : 'es'} over ${d.bounceFlagPct}% bounces · ${IST_DAY(now)}`
    : d.reputationFlag ? `Deliverability · receiving servers are blocking us · ${IST_DAY(now)}` : `Deliverability · weekly summary · ${IST_DAY(now)}`;
  const td = (v: string, right = true) => `<td style="padding:4px 10px;border-bottom:1px solid #eee;${right ? 'text-align:right;' : ''}font-size:13px">${v}</td>`;
  const th = (v: string, right = true) => `<th style="padding:4px 10px;border-bottom:2px solid #ddd;${right ? 'text-align:right;' : 'text-align:left;'}font-size:12px;color:#718096">${escapeHtml(v)}</th>`;
  const table = (head: string[], rows: string[]) => `<table style="border-collapse:collapse;margin:6px 0 14px"><tr>${head.map((h, i) => th(h, i > 0)).join('')}</tr>${rows.join('')}</table>`;
  const channelRows = d.channels.map((c) => `<tr>${td(escapeHtml(c.label), false)}${td(fmt(c.sent))}${td(fmt(c.delivered))}${td(fmt(c.bounced))}${td(show(c.bouncePct))}${td(show(c.previousBouncePct))}${td(c.channel === 'RECRUITER' ? '—' : fmt(c.unsubscribed))}</tr>`);
  const mailboxRows = d.mailboxes.slice(0, 12).map((m) => `<tr style="${m.flagged ? 'background:#fff1f2;' : ''}">${td(`${m.flagged ? '● ' : ''}${escapeHtml(m.email)}`, false)}${td(fmt(m.sent))}${td(fmt(m.bounced))}${td(`<strong style="color:${m.flagged ? '#ED0331' : 'inherit'}">${show(m.pct)}</strong>`)}</tr>`);
  const reasonRows = d.reasons.slice(0, 6).map((r) => `<tr>${td(escapeHtml(r.label), false)}${td(fmt(r.count))}${td(`${r.sharePct}%`)}</tr>`);
  const advice = d.reputationFlag
    ? `<p style="margin:0 0 12px;font-size:13px;color:#b45309"><strong>${d.reputationPct}% of the bounces are policy or spam blocks.</strong> That points to the sending reputation, not the list: cleaning addresses will not fix it. Slow down and check the domain's authentication on the Deliverability page.</p>`
    : '';
  const flaggedText = flagged ? `<p style="margin:0 0 12px;font-size:13px;color:#ED0331"><strong>${flagged} mailbox${flagged === 1 ? '' : 'es'} with ${d.bounceFlagPct}% or more of the last 7 days' mail bounced</strong> (at least ${d.minSends} emails). Rest these mailboxes and check the list they sent to.</p>` : '';
  const body = [
    flaggedText, advice,
    `<h3 style="margin:14px 0 2px;font-size:15px">By channel · last 7 days</h3>`,
    table(['Channel', 'Sent', 'Delivered', 'Bounced', 'Bounce rate', 'Week before', 'Unsubscribed'], channelRows),
    `<h3 style="margin:14px 0 2px;font-size:15px">By mailbox · most bounces first</h3>`,
    mailboxRows.length ? table(['Mailbox', 'Sent', 'Bounced', 'Bounce rate'], mailboxRows) : `<p style="font-size:13px;color:#718096">No mailbox sent mail in the last 7 days.</p>`,
    d.reasons.length ? `<h3 style="margin:14px 0 2px;font-size:15px">Why they bounced</h3>${table(['Cause', 'Bounces', 'Share'], reasonRows)}` : '',
    `<p style="margin:12px 0 0;font-size:13px"><a href="${escapeHtml(base)}/reports/outreach?days=7" style="color:#ED0331">Open the Outreach report</a> to see the recipients behind any of these numbers.</p>`,
    `<p style="margin:10px 0 0;font-size:12px;color:#718096">Sent = emails that left in the last 7 days (Recruiter Bulk Send: one row per recruiter). Bounce rate = bounced ÷ sent. Unsubscribes are counted for campaigns and Quick Send. A mailbox is flagged at ${d.bounceFlagPct}% on at least ${d.minSends} emails.</p>`,
  ].join('\n');
  const lines = [
    ...d.flagged.map((m) => `• :warning: ${m.email}: ${m.pct}% bounced (${fmt(m.bounced)} of ${fmt(m.sent)})`),
    ...(d.reputationFlag ? [`• :no_entry: ${d.reputationPct}% of bounces are policy or spam blocks (reputation)`] : []),
    ...d.channels.filter((c) => c.sent > 0).map((c) => `• ${c.label}: ${fmt(c.sent)} sent, ${fmt(c.bounced)} bounced (${show(c.bouncePct)})`),
  ];
  return {
    subject,
    html: systemEmailShell('Deliverability digest', `${IST_DAY(d.from)} to ${IST_DAY(d.to)} · bounces and unsubscribes per channel and mailbox`, body),
    slackText: `*${subject}*\n${lines.join('\n')}\n<${base}/reports/outreach?days=7|Outreach report>`,
  };
}

export const DELIVERABILITY_SPEC: AlertSpec<DeliverabilityData> = {
  kind: 'DELIVERABILITY_DIGEST',
  marker: 'lastDeliverabilityDigestOn',
  slackName: { username: 'MailFlow Deliverability', iconEmoji: ':mailbox_with_mail:' },
  enabled: (s) => s.alerts.deliverabilityDigest.enabled,
  lastRunOn: (s) => s.lastDeliverabilityDigestOn,
  collect: collectDeliverability,
  items: (d) => d.flagged.length + (d.reputationFlag ? 1 : 0),
  shouldSend: shouldSendDeliverability,
  render: (d, now) => renderDeliverability(d, now),
};
