import { prisma } from '@/lib/db/client';

/**
 * WhatsApp Sender in the daily and weekly report: what was handed to WhatsApp in the report's window, by campaign and by person.
 *
 * Kept apart from the email numbers on purpose: a WhatsApp message is not an email (other cost, other states, other people), so it
 * never changes "Emails sent" or "People reached". The section only exists when there is something to report; an organisation that
 * does not use WhatsApp Sender sees no change in its report. Test sends are not counted.
 *
 * What the words mean:
 * - messages: handed to WhatsApp (AiSensy accepted them) inside the window
 * - delivered / read: of those messages, how many have been confirmed so far (only when the provider reports back: `tracked`)
 * - failed: refused or failed inside the window
 * - uncertain: the answer was lost; these are never re-sent by themselves and need a person to look
 */

export interface WhatsAppLine {
  name: string;
  messages: number;
  people: number;
  delivered: number;
  read: number;
  failed: number;
}

export interface WhatsAppActivity {
  messages: number;
  people: number;
  /** How many named sends the messages belong to. */
  sends: number;
  delivered: number;
  read: number;
  failed: number;
  uncertain: number;
  replied: number;
  /** False until the provider has told us about the delivery of at least one of these messages: delivered / read are then unknown, not zero. */
  tracked: boolean;
  /** Delivered and read messages at the rate that applied (rupees, without GST); null when delivery is not tracked. */
  costInr: number | null;
  byCampaign: WhatsAppLine[];
  byUser: WhatsAppLine[];
}

/** One recipient row, as much as the report needs. */
export interface WhatsAppReportRow {
  sendId: string;
  campaignId: string;
  createdById: string;
  /** The send's delivery tracking: OFF until the first real webhook event, then ON. */
  tracking: string;
  phone: string | null;
  status: string;
  acceptedAt: Date | null;
  deliveredAt: Date | null;
  readAt: Date | null;
  failedAt: Date | null;
  claimedAt: Date | null;
  repliedAt: Date | null;
  rateInr: number | null;
}

const within = (d: Date | null, from: Date, to: Date) => !!d && d >= from && d < to;

type Acc = { messages: number; phones: Set<string>; delivered: number; read: number; failed: number };
const emptyAcc = (): Acc => ({ messages: 0, phones: new Set(), delivered: 0, read: 0, failed: 0 });
const lineOf = (name: string, a: Acc): WhatsAppLine => ({ name, messages: a.messages, people: a.phones.size, delivered: a.delivered, read: a.read, failed: a.failed });
const bySize = (x: WhatsAppLine, y: WhatsAppLine) => y.messages - x.messages || y.failed - x.failed || x.name.localeCompare(y.name);

/** The numbers of the report from the recipient rows (pure, so it can be tested without a database). */
export function summariseWhatsApp(
  rows: WhatsAppReportRow[],
  from: Date,
  to: Date,
  names: { campaigns: Map<string, string>; users: Map<string, string> },
): WhatsAppActivity | null {
  const total = emptyAcc();
  const sends = new Set<string>();
  const campaigns = new Map<string, Acc>();
  const users = new Map<string, Acc>();
  let uncertain = 0;
  let replied = 0;
  let tracked = false;
  let cost = 0;

  for (const r of rows) {
    const sent = within(r.acceptedAt, from, to);
    const failed = within(r.failedAt, from, to);
    const lost = r.status === 'UNCERTAIN' && within(r.claimedAt, from, to);
    if (!sent && !failed && !lost) continue;
    sends.add(r.sendId);
    const parts = [total, campaigns.get(r.campaignId) ?? campaigns.set(r.campaignId, emptyAcc()).get(r.campaignId)!, users.get(r.createdById) ?? users.set(r.createdById, emptyAcc()).get(r.createdById)!];
    if (lost) uncertain++;
    for (const p of parts) {
      if (failed) p.failed++;
      if (sent) {
        p.messages++;
        if (r.phone) p.phones.add(r.phone);
      }
    }
    if (!sent) continue;
    if (r.tracking === 'ON') tracked = true;
    const wasRead = !!r.readAt || r.status === 'READ';
    const wasDelivered = wasRead || !!r.deliveredAt || r.status === 'DELIVERED';
    if (r.repliedAt) replied++;
    if (wasDelivered) cost += r.rateInr ?? 0;
    for (const p of parts) {
      if (wasDelivered) p.delivered++;
      if (wasRead) p.read++;
    }
  }
  if (!sends.size) return null;

  return {
    messages: total.messages,
    people: total.phones.size,
    sends: sends.size,
    delivered: total.delivered,
    read: total.read,
    failed: total.failed,
    uncertain,
    replied,
    tracked,
    costInr: tracked ? Math.round(cost * 100) / 100 : null,
    byCampaign: [...campaigns].map(([id, a]) => lineOf(names.campaigns.get(id) ?? 'A campaign that was removed', a)).sort(bySize),
    byUser: [...users].map(([id, a]) => lineOf(names.users.get(id) ?? 'Unknown user', a)).sort(bySize),
  };
}

/**
 * Reads the window from the database. A problem here (the tables are missing, the database hiccups) must never cost the report,
 * so it is logged and the report goes out without the WhatsApp section.
 */
export async function collectWhatsAppActivity(organizationId: string, from: Date, to: Date): Promise<WhatsAppActivity | null> {
  try {
    const found = await prisma.whatsAppRecipient.findMany({
      where: {
        organizationId,
        send: { isTest: false },
        OR: [{ acceptedAt: { gte: from, lt: to } }, { failedAt: { gte: from, lt: to } }, { status: 'UNCERTAIN', claimedAt: { gte: from, lt: to } }],
      },
      select: {
        sendId: true,
        campaignId: true,
        phoneE164: true,
        status: true,
        acceptedAt: true,
        deliveredAt: true,
        readAt: true,
        failedAt: true,
        claimedAt: true,
        repliedAt: true,
        rateInr: true,
        send: { select: { createdById: true, deliveryTracking: true } },
      },
    });
    if (!found.length) return null;
    const rows: WhatsAppReportRow[] = found.map((r) => ({
      sendId: r.sendId,
      campaignId: r.campaignId,
      createdById: r.send.createdById,
      tracking: r.send.deliveryTracking,
      phone: r.phoneE164,
      status: r.status,
      acceptedAt: r.acceptedAt,
      deliveredAt: r.deliveredAt,
      readAt: r.readAt,
      failedAt: r.failedAt,
      claimedAt: r.claimedAt,
      repliedAt: r.repliedAt,
      rateInr: r.rateInr === null ? null : Number(r.rateInr),
    }));
    const [campaigns, users] = await Promise.all([
      prisma.whatsAppCampaign.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.campaignId))] } }, select: { id: true, name: true } }),
      prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdById))] } }, select: { id: true, name: true, email: true } }),
    ]);
    return summariseWhatsApp(rows, from, to, {
      campaigns: new Map(campaigns.map((c) => [c.id, c.name])),
      users: new Map(users.map((u) => [u.id, u.name || u.email])),
    });
  } catch (err) {
    console.error('[report] the WhatsApp part of the report could not be read, the report goes out without it:', err);
    return null;
  }
}

/** "1,240 WhatsApp messages to 1,180 people" — the one-line form for subjects and captions. */
export function whatsappHeadline(w: WhatsAppActivity): string {
  const n = (v: number) => v.toLocaleString('en-IN');
  return `${n(w.messages)} WhatsApp message${w.messages === 1 ? '' : 's'} to ${n(w.people)} ${w.people === 1 ? 'person' : 'people'}`;
}

/** What to tell when the provider has not reported back: delivered / read are unknown, not zero. */
export const WHATSAPP_UNTRACKED_NOTE = 'Delivery is not tracked yet, so delivered and read are shown as "—" (set up the delivery address in WhatsApp Sender → Setup).';
