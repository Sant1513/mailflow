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
