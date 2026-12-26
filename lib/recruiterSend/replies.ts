import { prisma } from '@/lib/db/client';
import { recordHardBounce } from '@/lib/email/bounces';

/**
 * Replies to Recruiter Bulk Send emails (used by lib/gmail/ingest.ts and lib/gmail/sync.ts).
 *
 * Ownership: the conversation belongs to the admin who made the send — their workspace —
 * even when a teammate's backup mailbox carried the email. The mailbox owner doesn't see it
 * (access is by workspace; see lib/conversations/access.ts). It is ASSIGNED to the person named
 * in the send's Reply-To when that is a member of the organisation (recruiterAssigneeId), else to
 * the admin: an assignee sees it in their own Inbox and bell.
 *
 * One conversation per recruiter: with BCC, every recruiter who answers lands in the SAME
 * Gmail thread in the sending mailbox. A conversation is keyed by (mailbox, gmailThreadId),
 * so a recruiter conversation stores "<gmail thread id>#<recruiter email>" as its key, and
 * gmailThreadOf() gives back the real thread id when replying.
 */
export interface RecruiterReplyMatch {
  blastId: string;
  blastName: string;
  organizationId: string;
  workspaceId: string;
  adminId: string;
  /** The send's Reply-To as typed (may be empty), see recruiterAssigneeId(). */
  replyTo: string | null;
}

const KEY_SEPARATOR = '#';

/** The conversation key for one recruiter's replies within a Gmail thread. */
export function recruiterThreadKey(gmailThreadId: string, email: string): string {
  return `${gmailThreadId}${KEY_SEPARATOR}${email.trim().toLowerCase()}`;
}

/** The Gmail thread a conversation lives in (strips the recruiter suffix; Gmail ids never contain '#'). */
export function gmailThreadOf(conversationKey: string | null): string | null {
  if (!conversationKey) return null;
  const at = conversationKey.indexOf(KEY_SEPARATOR);
  return at === -1 ? conversationKey : conversationKey.slice(0, at);
}

interface MailboxRef {
  id: string;
  organizationId: string;
}

/**
 * Which recruiter send a message answers, if any: by the Message-ID it replies to (any mailbox
 * in the organization — with Reply-To set, recruiters answer a different mailbox than the one
 * that sent), or by sitting in the Gmail thread the send started in this mailbox.
 */
export async function findRecruiterSend(mailbox: MailboxRef, referencedIds: string[], gmailThreadId: string | null): Promise<RecruiterReplyMatch | null> {
  const or = [
    ...(referencedIds.length ? [{ messageIdHeader: { in: referencedIds }, blast: { organizationId: mailbox.organizationId } }] : []),
    ...(gmailThreadId ? [{ gmailThreadId, accountId: mailbox.id }] : []),
  ];
  if (!or.length) return null;
  const group = await prisma.recruiterBlastGroup.findFirst({
    where: { status: 'SENT', OR: or },
    select: { blast: { select: { id: true, name: true, organizationId: true, workspaceId: true, createdById: true, replyTo: true } } },
  });
  return group
    ? { blastId: group.blast.id, blastName: group.blast.name, organizationId: group.blast.organizationId, workspaceId: group.blast.workspaceId, adminId: group.blast.createdById, replyTo: group.blast.replyTo ?? null }
    : null;
}

/** The email addresses in a Reply-To value ("a@x.com", "Name <a@x.com>", "a@x.com, b@y.com"), lower-cased, in order, once each. */
export function replyToAddresses(replyTo: string | null | undefined): string[] {
  if (!replyTo) return [];
  const found = replyTo.match(/[^\s<>,;"']+@[^\s<>,;"']+/g) ?? [];
  return [...new Set(found.map((a) => a.toLowerCase()))];
}

/**
 * Who a new recruiter conversation is assigned to: the person named in the send's Reply-To when that
 * address belongs to an active member of the organisation (the Reply-To is who the sender wants the
 * answers to go to, and the assignee is whose inbox and bell they show up in), else the admin who made
 * the send. When the sender's own address is in the Reply-To, it stays with the sender. The workspace
 * and owner stay the admin's either way.
 */
export async function recruiterAssigneeId(match: Pick<RecruiterReplyMatch, 'organizationId' | 'adminId' | 'replyTo'>): Promise<string> {
  const addresses = replyToAddresses(match.replyTo);
  if (!addresses.length) return match.adminId;
  const people = await prisma.user.findMany({
    where: { organizationId: match.organizationId, status: 'ACTIVE', email: { in: addresses, mode: 'insensitive' } },
    select: { id: true, email: true },
  });
  if (people.some((p) => p.id === match.adminId)) return match.adminId;
  for (const address of addresses) {
    const person = people.find((p) => p.email.toLowerCase() === address);
    if (person) return person.id;
  }
  return match.adminId;
}

/** Of these Gmail threads (this mailbox) / Message-IDs (the organization), which belong to recruiter sends — sync triage, bulk. */
export async function recruiterSendRefs(mailbox: MailboxRef, threadIds: string[], messageIds: string[]): Promise<{ threads: Set<string>; messageIds: Set<string> }> {
  const threads = new Set<string>();
  const ids = new Set<string>();
  if (!threadIds.length && !messageIds.length) return { threads, messageIds: ids };
  const rows = await prisma.recruiterBlastGroup.findMany({
    where: {
      status: 'SENT',
      OR: [
        ...(threadIds.length ? [{ gmailThreadId: { in: threadIds }, accountId: mailbox.id }] : []),
        ...(messageIds.length ? [{ messageIdHeader: { in: messageIds }, blast: { organizationId: mailbox.organizationId } }] : []),
      ],
    },
    select: { gmailThreadId: true, messageIdHeader: true, accountId: true },
  });
  for (const r of rows) {
    if (r.gmailThreadId && r.accountId === mailbox.id) threads.add(r.gmailThreadId);
    if (r.messageIdHeader) ids.add(r.messageIdHeader);
  }
  return { threads, messageIds: ids };
}

/** The recruiter as a contact in the admin's workspace (created on first reply). */
export async function recruiterContact(match: RecruiterReplyMatch, email: string, name: string | null): Promise<string> {
  const primaryEmail = email.trim().toLowerCase();
  const contact = await prisma.contact.upsert({
    where: { workspaceId_primaryEmail: { workspaceId: match.workspaceId, primaryEmail } },
    create: { organizationId: match.organizationId, workspaceId: match.workspaceId, primaryEmail, name: name?.trim() || null },
    update: {},
    select: { id: true },
  });
  return contact.id;
}

/** Bounced recruiters show as "bounced" with the reason on the send's page. */
export async function markRecruiterBounced(blastId: string, emails: string[], detail: string): Promise<void> {
  if (!emails.length) return;
  await prisma.recruiterBlastRecipient.updateMany({
    where: { blastId, email: { in: emails.map((e) => e.trim().toLowerCase()) } },
    data: { status: 'BOUNCED', skipReason: detail.slice(0, 300) },
  });
}

/** An address Gmail refused outright when sending: on the suppression list, so it's never mailed again. */
export async function suppressRejectedRecruiter(workspaceId: string, email: string, detail: string): Promise<void> {
  await recordHardBounce({ workspaceId, email, detail });
}

/**
 * Remembers an automatic answer (out of office, auto-reply) from a recruiter, with the day they say they are back when the message
 * gives one. It is NOT a reply: repliedAt stays empty, so the recruiter is still in "no reply" and still gets the follow-up, unless
 * the person making the follow-up chooses to leave out those who are away (lib/recruiterSend/followUp.ts). Like a reply it counts for
 * every round of the chain, and the newest automatic answer wins (an older one never overwrites a newer one).
 */
export async function markRecruiterAutoReply(blastId: string, email: string, at: Date, kind: 'OUT_OF_OFFICE' | 'AUTO_REPLY', awayUntil: Date | null): Promise<void> {
  const blast = await prisma.recruiterBlast.findUnique({ where: { id: blastId }, select: { rootBlastId: true } });
  const rootId = blast?.rootBlastId ?? blastId;
  await prisma.recruiterBlastRecipient.updateMany({
    where: {
      blast: { OR: [{ id: rootId }, { rootBlastId: rootId }] },
      email: email.trim().toLowerCase(),
      OR: [{ autoReplyAt: null }, { autoReplyAt: { lt: at } }],
    },
    data: { autoReplyAt: at, autoReplyKind: kind, awayUntil: kind === 'OUT_OF_OFFICE' ? awayUntil : null },
  });
}

/**
 * Marks the recruiter as having replied, for the send's page. Follow-ups share a Gmail thread with
 * the send they follow up, so the reply counts for every round of the chain (a recruiter who
 * answered round 1 is "replied" in round 2 too, and is left out of the next follow-up).
 */
export async function markRecruiterReplied(blastId: string, email: string, at: Date): Promise<void> {
  const blast = await prisma.recruiterBlast.findUnique({ where: { id: blastId }, select: { rootBlastId: true } });
  const rootId = blast?.rootBlastId ?? blastId;
  await prisma.recruiterBlastRecipient.updateMany({
    where: { blast: { OR: [{ id: rootId }, { rootBlastId: rootId }] }, email: email.trim().toLowerCase(), repliedAt: null },
    data: { repliedAt: at },
  });
}
