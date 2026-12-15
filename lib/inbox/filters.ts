import type { Prisma } from '@prisma/client';
import { istRange } from '@/lib/dates/istRange';

/**
 * The Inbox's advanced filters: who the conversation is with (sender), a date range (India days) and where it came from.
 * Pure (no database) so the rules are unit-tested; app/api/inbox/route.ts adds the conditions to the list, its counts and its export.
 *
 *  - sender   text; matches the other party's address, the contact's name or address (case-insensitive, part of a word is enough, so
 *             a company domain such as "drillbitglobal.com" lists everyone there).
 *  - from/to  India calendar days (YYYY-MM-DD), both ends included; either may be missing; reversed ends are swapped.
 *  - dateBy   which date the range applies to: the LAST message (default: what the list is sorted by) or the FIRST one (when it started).
 *  - source   recruiter = conversations that answer a Recruiter Bulk Send; other = everything else.
 */
export interface InboxAdvanced {
  sender: string;
  from: string;
  to: string;
  dateBy: 'last' | 'first';
  source: 'any' | 'recruiter' | 'other';
}

export const NO_ADVANCED: InboxAdvanced = { sender: '', from: '', to: '', dateBy: 'last', source: 'any' };

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const SENDER_MAX = 120;

/** A real calendar day written YYYY-MM-DD, or ''. */
export function cleanDay(v: string | null | undefined): string {
  const s = (v ?? '').trim();
  if (!YMD.test(s)) return '';
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : '';
}

export function parseInboxAdvanced(params: { get(name: string): string | null }): InboxAdvanced {
  let from = cleanDay(params.get('from'));
  let to = cleanDay(params.get('to'));
  if (from && to && from > to) [from, to] = [to, from];
  const by = params.get('dateBy');
  const source = params.get('source');
  return {
    sender: (params.get('sender') ?? '').trim().slice(0, SENDER_MAX),
    from,
    to,
    dateBy: by === 'first' ? 'first' : 'last',
    source: source === 'recruiter' || source === 'other' ? source : 'any',
  };
}

/** How many of the advanced filters are set (the badge on the Filters button). */
export function advancedCount(a: InboxAdvanced): number {
  return (a.sender ? 1 : 0) + (a.from || a.to ? 1 : 0) + (a.source !== 'any' ? 1 : 0);
}

/** The conditions to AND into the list's where (empty when nothing is set). */
export function advancedWhere(a: InboxAdvanced): Prisma.ConversationWhereInput[] {
  const out: Prisma.ConversationWhereInput[] = [];
  if (a.sender) {
    const has = { contains: a.sender, mode: 'insensitive' as const };
    out.push({ OR: [{ recipientEmail: has }, { contact: { name: has } }, { contact: { primaryEmail: has } }] });
  }
  const range = istRange(a.from, a.to);
  if (range.gte || range.lt) out.push(a.dateBy === 'first' ? { firstMessageAt: range } : { lastMessageAt: range });
  if (a.source === 'recruiter') out.push({ recruiterBlastId: { not: null } });
  if (a.source === 'other') out.push({ recruiterBlastId: null });
  return out;
}
