import type { PrismaClient } from '@prisma/client';
import { uid } from './db';

/**
 * A small synthetic world for the metric tests: one organisation, two workspaces, a mailbox, campaigns and
 * Quick Sends, and helpers to add an email with a chosen outcome. Everything is invented (example.com).
 * Rows are created through Prisma's unchecked inputs inside a transaction with foreign keys off.
 */
export type Db = PrismaClient;

export interface World {
  orgId: string;
  userId: string;
  otherUserId: string;
  ws: string;
  ws2: string;
  accountId: string;
  account2Id: string;
  tag: string;
  cleanup: () => Promise<void>;
}

const noFk = async (db: Db, fn: (tx: any) => Promise<void>) => {
  await db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
      await fn(tx);
    },
    { timeout: 60_000, maxWait: 30_000 },
  );
};

export async function seedWorld(db: Db): Promise<World> {
  const tag = uid('w');
  const w: World = { orgId: `org_${tag}`, userId: `u1_${tag}`, otherUserId: `u2_${tag}`, ws: `ws1_${tag}`, ws2: `ws2_${tag}`, accountId: `acc1_${tag}`, account2Id: `acc2_${tag}`, tag, cleanup: async () => undefined };
  await noFk(db, async (tx) => {
    await tx.organization.create({ data: { id: w.orgId, name: `Org ${tag}`, allowedDomain: `${tag}.example.com` } });
    for (const [id, who] of [[w.userId, 'one'], [w.otherUserId, 'two']] as const) {
      await tx.user.create({ data: { id, organizationId: w.orgId, email: `${who}.${tag}@${tag}.example.com`, name: `User ${who}` } });
    }
    await tx.workspace.create({ data: { id: w.ws, organizationId: w.orgId, ownerId: w.userId, name: `WS1 ${tag}` } });
    await tx.workspace.create({ data: { id: w.ws2, organizationId: w.orgId, ownerId: w.otherUserId, name: `WS2 ${tag}` } });
    await tx.emailProviderAccount.create({ data: { id: w.accountId, organizationId: w.orgId, workspaceId: w.ws, userId: w.userId, emailAddress: `sender1.${tag}@${tag}.example.com` } });
    await tx.emailProviderAccount.create({ data: { id: w.account2Id, organizationId: w.orgId, workspaceId: w.ws2, userId: w.otherUserId, emailAddress: `sender2.${tag}@${tag}.example.com` } });
  });
  w.cleanup = async () => {
    // Children first; foreign keys are off so the order only matters for readability.
    await noFk(db, async (tx) => {
      const where = { organizationId: w.orgId };
      const campaigns = (await tx.campaign.findMany({ where, select: { id: true } })).map((c: any) => c.id);
      await tx.emailTrackingEvent.deleteMany({ where: { campaignId: { in: campaigns } } });
      await tx.record.deleteMany({ where: { id: { in: (await tx.emailJob.findMany({ where: { campaignId: { in: campaigns } }, select: { recordId: true } })).map((j: any) => j.recordId) } } });
      await tx.emailJob.deleteMany({ where: { campaignId: { in: campaigns } } });
      await tx.batch.deleteMany({ where: { campaignId: { in: campaigns } } });
      await tx.campaign.deleteMany({ where });
      const convs = (await tx.conversation.findMany({ where, select: { id: true } })).map((c: any) => c.id);
      await tx.conversationMessage.deleteMany({ where: { conversationId: { in: convs } } });
      await tx.conversation.deleteMany({ where });
      await tx.emailSuppression.deleteMany({ where: { workspaceId: { in: [w.ws, w.ws2] } } });
      const blasts = (await tx.recruiterBlast.findMany({ where, select: { id: true } })).map((b: any) => b.id);
      await tx.recruiterBlastRecipient.deleteMany({ where: { blastId: { in: blasts } } });
      await tx.recruiterBlastGroup.deleteMany({ where: { blastId: { in: blasts } } });
      await tx.recruiterBlast.deleteMany({ where });
      await tx.contact.deleteMany({ where });
      await tx.emailProviderAccount.deleteMany({ where });
      await tx.workspace.deleteMany({ where });
      await tx.user.deleteMany({ where });
      await tx.organization.deleteMany({ where: { id: w.orgId } });
    });
  };
  return w;
}

export async function seedCampaign(db: Db, w: World, opts: { workspaceId?: string; quick?: boolean; createdById?: string; name?: string } = {}) {
  const id = uid('camp');
  const workspaceId = opts.workspaceId ?? w.ws;
  await noFk(db, async (tx) => {
    await tx.campaign.create({
      data: {
        id, organizationId: w.orgId, workspaceId, name: opts.name ?? `Campaign ${id}`, datasetId: 'ds', templateId: 'tpl', templateVersionId: 'tv', createdById: opts.createdById ?? w.userId,
        status: 'COMPLETED', ...(opts.quick ? { description: 'Quick Send' } : {}),
      },
    });
    await tx.batch.create({ data: { id: `${id}_b`, campaignId: id, label: 'B1', status: 'COMPLETED' } });
  });
  return { id, batchId: `${id}_b`, workspaceId };
}

export interface EmailSpec {
  /** recipient local part (the address is `<who>@recipients.example.com`) */
  who: string;
  sentAt: Date;
  accountId?: string;
  status?: 'SENT' | 'FAILED' | 'QUEUED' | 'SKIPPED';
  /** open hits: [seconds after sent, automated?] */
  opens?: [number, boolean?][];
  clicks?: [number, boolean?][];
  /** the recipient bounced (a BOUNCED suppression, created `bouncedAfterMin` after the send) */
  bouncedAfterMin?: number;
  /** a person replied in the email's thread */
  reply?: 'human' | 'auto';
  unsubscribedAfterMin?: number;
}

/** Adds one email of a campaign with the outcome described. Returns its job id. */
export async function seedEmail(db: Db, w: World, camp: { id: string; batchId: string; workspaceId: string }, spec: EmailSpec): Promise<string> {
  const id = uid('job');
  const email = `${spec.who}@recipients.example.com`;
  const account = spec.accountId ?? (camp.workspaceId === w.ws ? w.accountId : w.account2Id);
  const thread = `thr_${id}`;
  await noFk(db, async (tx) => {
    // The send's data row (the drill lists read it for the contact's name).
    await tx.record.create({ data: { id: `rec_${id}`, datasetId: 'ds', data: {} } });
    await tx.emailJob.create({
      data: {
        id, batchId: camp.batchId, campaignId: camp.id, recordId: `rec_${id}`, templateVersionId: 'tv', toEmail: email, fromName: 'Sender', fromEmail: `sender@${w.tag}.example.com`, subject: `Hello ${spec.who}`, html: '<p>hi</p>',
        status: spec.status ?? 'SENT', sentAt: spec.sentAt, gmailThreadId: thread, emailProviderAccountId: account,
      },
    });
    for (const [kind, hits] of [['OPEN', spec.opens], ['CLICK', spec.clicks]] as const) {
      for (const [after, automated] of hits ?? []) {
        await tx.emailTrackingEvent.create({ data: { campaignId: camp.id, emailJobId: id, email, type: kind, automated: !!automated, userAgent: 'Mozilla/5.0 (test)', createdAt: new Date(spec.sentAt.getTime() + after * 1000) } });
      }
    }
    if (spec.bouncedAfterMin !== undefined) {
      await tx.emailSuppression.upsert({
        where: { workspaceId_email: { workspaceId: camp.workspaceId, email } },
        create: { workspaceId: camp.workspaceId, email, reason: 'BOUNCED', source: 'BOUNCE', campaignId: camp.id, createdAt: new Date(spec.sentAt.getTime() + spec.bouncedAfterMin * 60_000) },
        update: {},
      });
    }
    if (spec.unsubscribedAfterMin !== undefined) {
      await tx.emailSuppression.upsert({
        where: { workspaceId_email: { workspaceId: camp.workspaceId, email } },
        create: { workspaceId: camp.workspaceId, email, reason: 'UNSUBSCRIBED', source: 'UNSUBSCRIBE', campaignId: camp.id, createdAt: new Date(spec.sentAt.getTime() + spec.unsubscribedAfterMin * 60_000) },
        update: {},
      });
    }
    if (spec.reply) {
      const contactId = `ct_${id}`;
      await tx.contact.create({ data: { id: contactId, organizationId: w.orgId, workspaceId: camp.workspaceId, primaryEmail: email } });
      const convId = `cv_${id}`;
      await tx.conversation.create({
        data: { id: convId, organizationId: w.orgId, workspaceId: camp.workspaceId, ownerId: w.userId, contactId, recipientEmail: email, subject: `Hello ${spec.who}`, emailProviderAccountId: account, gmailThreadId: thread, status: 'OPEN', firstMessageAt: spec.sentAt, lastMessageAt: new Date(spec.sentAt.getTime() + 3_600_000) },
      });
      await tx.conversationMessage.create({ data: { id: `${convId}_out`, conversationId: convId, direction: 'OUTBOUND', senderEmail: `sender@${w.tag}.example.com`, recipientEmail: email, classification: 'UNKNOWN', sentAt: spec.sentAt, status: 'SENT' } });
      await tx.conversationMessage.create({
        data: { id: `${convId}_in`, conversationId: convId, direction: 'INBOUND', senderEmail: email, recipientEmail: `sender@${w.tag}.example.com`, classification: spec.reply === 'human' ? 'HUMAN_REPLY' : 'AUTO_REPLY', sentAt: new Date(spec.sentAt.getTime() + 3_600_000), receivedAt: new Date(spec.sentAt.getTime() + 3_600_000) },
      });
    }
  });
  return id;
}

export interface ConversationSpec {
  key: string;
  status: 'OPEN' | 'IN_PROGRESS' | 'WAITING_FOR_STUDENT' | 'RESOLVED' | 'CLOSED';
  /**
   * human: we wrote and a person answered. ours-only: we wrote, nobody answered. auto-only: we wrote, an out-of-office came back.
   * reports-only: only a bounce notice (a thread the Inbox hides).
   */
  kind: 'human' | 'ours-only' | 'auto-only' | 'reports-only';
  workspaceId?: string;
  unread?: boolean;
  /** a Recruiter Bulk Send thread */
  blastId?: string;
  /** when we wrote first, and how long the person took to answer / we took to answer them (minutes) */
  at?: Date;
  personAnswersAfterMin?: number;
  weAnswerAfterMin?: number;
  assigneeId?: string;
  gmailThreadId?: string;
  accountId?: string;
}

/** Adds one conversation with the messages its kind implies. Returns its id. */
export async function seedConversation(db: Db, w: World, spec: ConversationSpec): Promise<string> {
  const id = `cv_${spec.key}_${w.tag}`;
  const workspaceId = spec.workspaceId ?? w.ws;
  const email = `${spec.key}@people.example.com`;
  const at = spec.at ?? new Date(Date.now() - 86_400_000);
  const account = spec.accountId ?? (workspaceId === w.ws ? w.accountId : w.account2Id);
  const answered = new Date(at.getTime() + (spec.personAnswersAfterMin ?? 60) * 60_000);
  await noFk(db, async (tx) => {
    await tx.contact.create({ data: { id: `ct_${id}`, organizationId: w.orgId, workspaceId, primaryEmail: email } });
    await tx.conversation.create({
      data: {
        id, organizationId: w.orgId, workspaceId, ownerId: w.userId, contactId: `ct_${id}`, recipientEmail: email, subject: `Subject ${spec.key}`, emailProviderAccountId: account,
        gmailThreadId: spec.gmailThreadId ?? `thr_${id}`, status: spec.status, unread: !!spec.unread, recruiterBlastId: spec.blastId ?? null, assigneeId: spec.assigneeId ?? null, firstMessageAt: at, lastMessageAt: answered, createdAt: at,
      },
    });
    const out = { direction: 'OUTBOUND' as const, senderEmail: `sender@${w.tag}.example.com`, recipientEmail: email, classification: 'UNKNOWN' as const, status: 'SENT' as const };
    const inn = (classification: 'HUMAN_REPLY' | 'AUTO_REPLY' | 'BOUNCE') => ({ direction: 'INBOUND' as const, senderEmail: email, recipientEmail: `sender@${w.tag}.example.com`, classification, sentAt: answered, receivedAt: answered });
    if (spec.kind !== 'reports-only') await tx.conversationMessage.create({ data: { id: `${id}_o1`, conversationId: id, sentAt: at, ...out } });
    if (spec.kind === 'human') await tx.conversationMessage.create({ data: { id: `${id}_i1`, conversationId: id, ...inn('HUMAN_REPLY') } });
    if (spec.kind === 'auto-only') await tx.conversationMessage.create({ data: { id: `${id}_i1`, conversationId: id, ...inn('AUTO_REPLY') } });
    if (spec.kind === 'reports-only') await tx.conversationMessage.create({ data: { id: `${id}_i1`, conversationId: id, ...inn('BOUNCE') } });
    if (spec.kind === 'human' && spec.weAnswerAfterMin !== undefined) {
      await tx.conversationMessage.create({ data: { id: `${id}_o2`, conversationId: id, sentAt: new Date(answered.getTime() + spec.weAnswerAfterMin * 60_000), ...out } });
    }
  });
  return id;
}

/** Adds a suppression row directly (a person who unsubscribed, a bounced address, a manual block…). */
export async function seedSuppression(db: Db, w: World, spec: { email: string; reason: 'UNSUBSCRIBED' | 'BOUNCED' | 'MANUAL' | 'COMPLAINT'; workspaceId?: string; at?: Date; source?: string }) {
  await noFk(db, async (tx) => {
    await tx.emailSuppression.create({
      data: { workspaceId: spec.workspaceId ?? w.ws, email: spec.email, reason: spec.reason as any, source: (spec.source ?? (spec.reason === 'BOUNCED' ? 'BOUNCE' : spec.reason === 'UNSUBSCRIBED' ? 'UNSUBSCRIBE' : 'MANUAL')) as any, createdAt: spec.at ?? new Date() },
    });
  });
}

export interface BlastSpec {
  key: string;
  mode?: 'BCC' | 'INDIVIDUAL';
  startedAt: Date | null;
  /** a follow-up round of this send */
  parent?: { id: string; rootId: string; round: number };
  recipients: { email: string; status: 'PENDING' | 'QUEUED' | 'SENT' | 'SKIPPED' | 'FAILED' | 'BOUNCED'; sentAt?: Date; openCount?: number; /** the address emailed wrote back (what the reply scan stamps) */ repliedAt?: Date }[];
  groups?: { seq: number; status: 'PENDING' | 'SENDING' | 'SENT' | 'FAILED'; recipientCount: number; sentAt?: Date }[];
  workspaceId?: string;
  /** who launched it (default: the world's first user) */
  createdById?: string;
}

/** Adds a Recruiter Bulk Send (or one follow-up round of it) with its recruiters and Gmail messages. Returns its id. */
export async function seedBlast(db: Db, w: World, spec: BlastSpec): Promise<string> {
  const id = `blast_${spec.key}_${w.tag}`;
  const workspaceId = spec.workspaceId ?? w.ws;
  await noFk(db, async (tx) => {
    await tx.recruiterBlast.create({
      data: {
        id, organizationId: w.orgId, workspaceId, createdById: spec.createdById ?? w.userId, name: `Send ${spec.key}`, mode: spec.mode ?? 'BCC', subject: `Subject ${spec.key}`, html: '<p>x</p>', plainText: 'x', body: 'x',
        status: 'COMPLETED', startedAt: spec.startedAt, createdAt: spec.startedAt ?? new Date(),
        ...(spec.parent ? { parentBlastId: spec.parent.id, rootBlastId: spec.parent.rootId, round: spec.parent.round } : {}),
      },
    });
    for (const g of spec.groups ?? []) {
      await tx.recruiterBlastGroup.create({ data: { id: `${id}_g${g.seq}`, blastId: id, seq: g.seq, status: g.status, recipientCount: g.recipientCount, sentAt: g.sentAt ?? null } });
    }
    for (const r of spec.recipients) {
      await tx.recruiterBlastRecipient.create({
        data: { blastId: id, email: r.email, status: r.status, groupId: spec.groups?.[0] && ['SENT', 'BOUNCED'].includes(r.status) ? `${id}_g${spec.groups[0].seq}` : null, sentAt: r.sentAt ?? (['SENT', 'BOUNCED'].includes(r.status) ? spec.startedAt : null), openCount: r.openCount ?? 0, ...(r.repliedAt ? { repliedAt: r.repliedAt } : {}) },
      });
    }
  });
  return id;
}
