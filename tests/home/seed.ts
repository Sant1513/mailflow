import type { PrismaClient } from '@prisma/client';
import { days, hours, minutes, uid } from './time';

/**
 * A small synthetic world for the Home / health tests: one organisation, two workspaces, fixture users of every role,
 * mailboxes, campaigns, Quick Sends, Recruiter Bulk Sends, bounces, soft bounces and a handful of stuck, stale and
 * unanswered things. Everything is invented (example.com). While seeding, every send is also written to a JS-side
 * ledger, so a test can compare the SQL cohort with an expectation that never touched SQL.
 */
export type Db = PrismaClient;
export type Channel3 = 'campaign' | 'quick' | 'recruiter';

export interface LedgerRow {
  channel: Channel3;
  ws: string;
  accountId: string;
  person: string;
  bounced: boolean;
  category: string | null;
  at: Date;
  unsub: boolean;
}

export interface World {
  tag: string;
  now: Date;
  orgId: string;
  ws1: string;
  ws2: string;
  users: { superAdmin: string; admin: string; operator: string; operator2: string; admin2: string; admin3: string };
  acc: { a1: string; a2: string; b1: string; expired: string; unread: string };
  ledger: LedgerRow[];
  cleanup: () => Promise<void>;
}

const noFk = async (db: Db, fn: (tx: any) => Promise<void>) => {
  await db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
      await fn(tx);
    },
    { timeout: 120_000, maxWait: 30_000 },
  );
};

export async function seedWorld(db: Db, now = new Date()): Promise<World> {
  const tag = uid('h');
  const w: World = {
    tag,
    now,
    orgId: `org_${tag}`,
    ws1: `ws1_${tag}`,
    ws2: `ws2_${tag}`,
    users: { superAdmin: `usa_${tag}`, admin: `uad_${tag}`, operator: `uop_${tag}`, operator2: `uo2_${tag}`, admin2: `uad2_${tag}`, admin3: `uad3_${tag}` },
    acc: { a1: `a1_${tag}`, a2: `a2_${tag}`, b1: `b1_${tag}`, expired: `ex_${tag}`, unread: `un_${tag}` },
    ledger: [],
    cleanup: async () => undefined,
  };
  const dom = `${tag}.example.com`;
  await noFk(db, async (tx) => {
    await tx.organization.create({ data: { id: w.orgId, name: `Org ${tag}`, allowedDomain: dom } });
    const user = (id: string, who: string, role: string) => tx.user.create({ data: { id, organizationId: w.orgId, email: `${who}@${dom}`, name: `Fixture ${who}`, role } });
    await user(w.users.superAdmin, 'superadmin', 'SUPER_ADMIN');
    await user(w.users.admin, 'admin', 'ADMIN');
    await user(w.users.operator, 'operator', 'OPERATOR');
    await user(w.users.operator2, 'operator2', 'OPERATOR');
    await user(w.users.admin2, 'admin2', 'ADMIN');
    await user(w.users.admin3, 'admin3', 'ADMIN');
    await tx.workspace.create({ data: { id: w.ws1, organizationId: w.orgId, ownerId: w.users.admin, name: `WS1 ${tag}` } });
    await tx.workspace.create({ data: { id: w.ws2, organizationId: w.orgId, ownerId: w.users.operator2, name: `WS2 ${tag}` } });
    const fresh = new Date(now.getTime() - minutes(30));
    const acct = (id: string, ws: string, userId: string, name: string, extra: Record<string, unknown> = {}) =>
      tx.emailProviderAccount.create({
        data: { id, organizationId: w.orgId, workspaceId: ws, userId, emailAddress: `${name}@${dom}`, refreshTokenEnc: 'x', lastSyncAt: fresh, replyScanAt: fresh, bounceScanAt: fresh, ...extra },
      });
    await acct(w.acc.a1, w.ws1, w.users.admin, 'box.a1');
    await acct(w.acc.a2, w.ws1, w.users.operator, 'box.a2');
    await acct(w.acc.b1, w.ws2, w.users.operator2, 'box.b1');
    await acct(w.acc.expired, w.ws1, w.users.admin2, 'box.expired', { status: 'EXPIRED' });
    await acct(w.acc.unread, w.ws1, w.users.admin3, 'box.unread', { lastSyncAt: new Date(now.getTime() - days(5)), replyScanAt: null });
  });
  w.cleanup = async () => {
    await noFk(db, async (tx) => {
      const where = { organizationId: w.orgId };
      const campaigns = (await tx.campaign.findMany({ where, select: { id: true } })).map((c: any) => c.id);
      await tx.record.deleteMany({ where: { datasetId: `ds_${w.tag}` } });
      await tx.emailJob.deleteMany({ where: { campaignId: { in: campaigns } } });
      await tx.batch.deleteMany({ where: { campaignId: { in: campaigns } } });
      await tx.campaign.deleteMany({ where });
      const convs = (await tx.conversation.findMany({ where, select: { id: true } })).map((c: any) => c.id);
      await tx.conversationMessage.deleteMany({ where: { conversationId: { in: convs } } });
      await tx.conversation.deleteMany({ where });
      await tx.contact.deleteMany({ where });
      await tx.emailSuppression.deleteMany({ where: { workspaceId: { in: [w.ws1, w.ws2] } } });
      await tx.softBounce.deleteMany({ where });
      const blasts = (await tx.recruiterBlast.findMany({ where, select: { id: true } })).map((b: any) => b.id);
      await tx.recruiterBlastRecipient.deleteMany({ where: { blastId: { in: blasts } } });
      await tx.recruiterBlastGroup.deleteMany({ where: { blastId: { in: blasts } } });
      await tx.recruiterBlast.deleteMany({ where });
      await tx.integrationSettings.deleteMany({ where });
      await tx.emailProviderAccount.deleteMany({ where });
      await tx.workspace.deleteMany({ where });
      await tx.user.deleteMany({ where });
      await tx.organization.deleteMany({ where: { id: w.orgId } });
    });
  };
  return w;
}

export const personEmail = (w: World, who: string) => `${who}@recipients.example.com`;

export interface CampaignSpec {
  workspaceId: string;
  name: string;
  quick?: boolean;
  status?: string;
  updatedAt?: Date;
  submittedAt?: Date;
  approvedAt?: Date;
}

export async function seedCampaign(db: Db, w: World, spec: CampaignSpec) {
  const id = uid('camp');
  const createdBy = spec.workspaceId === w.ws1 ? w.users.operator : w.users.operator2;
  await noFk(db, async (tx) => {
    await tx.campaign.create({
      data: {
        id, organizationId: w.orgId, workspaceId: spec.workspaceId, name: spec.name, datasetId: 'ds', templateId: 'tpl', templateVersionId: 'tv', createdById: createdBy,
        status: spec.status ?? 'COMPLETED', ...(spec.quick ? { description: 'Quick Send' } : {}),
        ...(spec.updatedAt ? { updatedAt: spec.updatedAt } : {}),
        ...(spec.submittedAt ? { submittedAt: spec.submittedAt } : {}),
        ...(spec.approvedAt ? { approvedAt: spec.approvedAt } : {}),
      },
    });
    await tx.batch.create({ data: { id: `${id}_b`, campaignId: id, label: 'B1', status: 'COMPLETED' } });
  });
  return { id, batchId: `${id}_b`, workspaceId: spec.workspaceId, quick: !!spec.quick };
}
export type SeededCampaign = Awaited<ReturnType<typeof seedCampaign>>;

export interface SendSpec {
  who: string;
  at: Date;
  accountId: string;
  /** a hard bounce, with its reason; the suppression is written `afterMin` after the send */
  bounce?: { category: string; afterMin?: number };
  /** the person unsubscribed this many minutes after the send */
  unsubAfterMin?: number;
}

/** A campaign (or Quick Send) email that left the mailbox. Also records it in the ledger. */
export async function seedSends(db: Db, w: World, camp: SeededCampaign, specs: SendSpec[]) {
  await noFk(db, async (tx) => {
    const jobs = specs.map((s, i) => ({
      id: uid('job'), batchId: camp.batchId, campaignId: camp.id, recordId: uid('rec'), templateVersionId: 'tv', toEmail: personEmail(w, s.who),
      fromName: 'Sender', fromEmail: `sender@${w.tag}.example.com`, subject: `Hello ${s.who}`, html: '<p>hi</p>', status: 'SENT', sentAt: s.at, emailProviderAccountId: s.accountId,
    }));
    if (jobs.length) await tx.emailJob.createMany({ data: jobs });
    // The send lists (drill kind emails-sent) read each email's Record; a bare id would make them fail on this data.
    if (jobs.length) await tx.record.createMany({ data: jobs.map((j) => ({ id: j.recordId, datasetId: `ds_${w.tag}`, data: {} })) });
    for (const s of specs) {
      const email = personEmail(w, s.who);
      if (s.bounce) {
        await tx.emailSuppression.upsert({
          where: { workspaceId_email: { workspaceId: camp.workspaceId, email } },
          create: { workspaceId: camp.workspaceId, email, reason: 'BOUNCED', source: 'BOUNCE', category: s.bounce.category, campaignId: camp.id, createdAt: new Date(s.at.getTime() + minutes(s.bounce.afterMin ?? 5)) },
          update: {},
        });
      }
      if (s.unsubAfterMin !== undefined) {
        await tx.emailSuppression.upsert({
          where: { workspaceId_email: { workspaceId: camp.workspaceId, email } },
          create: { workspaceId: camp.workspaceId, email, reason: 'UNSUBSCRIBED', source: 'UNSUBSCRIBE', campaignId: camp.id, createdAt: new Date(s.at.getTime() + minutes(s.unsubAfterMin)) },
          update: {},
        });
      }
      w.ledger.push({ channel: camp.quick ? 'quick' : 'campaign', ws: camp.workspaceId, accountId: s.accountId, person: email, bounced: !!s.bounce, category: s.bounce?.category ?? null, at: s.at, unsub: s.unsubAfterMin !== undefined });
    }
  });
}

/** Mail still waiting in a campaign (QUEUED): not part of any rate, only of the stuck-send rule. */
export async function seedQueued(db: Db, w: World, camp: SeededCampaign, n: number) {
  await noFk(db, async (tx) => {
    await tx.emailJob.createMany({
      data: Array.from({ length: n }, (_, i) => ({
        id: uid('jobq'), batchId: camp.batchId, campaignId: camp.id, recordId: uid('recq'), templateVersionId: 'tv', toEmail: personEmail(w, `queued${i}`),
        fromName: 'Sender', fromEmail: `sender@${w.tag}.example.com`, subject: 'queued', html: '<p>hi</p>', status: 'QUEUED',
      })),
    });
  });
}

export interface BlastSpec {
  workspaceId: string;
  name: string;
  status?: string;
  startedAt?: Date;
  updatedAt?: Date;
  parentBlastId?: string;
}

export async function seedBlast(db: Db, w: World, spec: BlastSpec) {
  const id = uid('blast');
  await noFk(db, async (tx) => {
    await tx.recruiterBlast.create({
      data: {
        id, organizationId: w.orgId, workspaceId: spec.workspaceId, createdById: w.users.admin, name: spec.name, subject: `Subject ${spec.name}`, html: '<p>x</p>', plainText: 'x', body: 'x',
        status: spec.status ?? 'COMPLETED', ...(spec.startedAt ? { startedAt: spec.startedAt } : {}), ...(spec.updatedAt ? { updatedAt: spec.updatedAt } : {}), ...(spec.parentBlastId ? { parentBlastId: spec.parentBlastId } : {}),
      },
    });
  });
  return { id, workspaceId: spec.workspaceId };
}
export type SeededBlast = Awaited<ReturnType<typeof seedBlast>>;

export interface RecruiterGroupSpec {
  seq: number;
  accountId: string;
  sentAt: Date;
  status?: string;
  /** [person, recipient status] */
  recipients: [string, 'SENT' | 'BOUNCED' | 'SKIPPED' | 'FAILED'][];
  /** reason for the BOUNCED ones (suppression row) */
  bounceCategory?: string;
}

export async function seedRecruiterGroup(db: Db, w: World, blast: SeededBlast, spec: RecruiterGroupSpec) {
  const gid = `${blast.id}_g${spec.seq}`;
  const gStatus = spec.status ?? 'SENT';
  await noFk(db, async (tx) => {
    await tx.recruiterBlastGroup.create({ data: { id: gid, blastId: blast.id, seq: spec.seq, status: gStatus, recipientCount: spec.recipients.length, accountId: spec.accountId, fromEmail: 'x@y.z', sentAt: spec.sentAt } });
    await tx.recruiterBlastRecipient.createMany({
      data: spec.recipients.map(([who, status], i) => ({ id: `${gid}_r${i}`, blastId: blast.id, email: personEmail(w, who), status, groupId: gid, sentAt: spec.sentAt })),
    });
    for (const [who, status] of spec.recipients) {
      if (status !== 'BOUNCED') continue;
      await tx.emailSuppression.upsert({
        where: { workspaceId_email: { workspaceId: blast.workspaceId, email: personEmail(w, who) } },
        create: { workspaceId: blast.workspaceId, email: personEmail(w, who), reason: 'BOUNCED', source: 'BOUNCE', category: spec.bounceCategory ?? 'USER_UNKNOWN', recruiterBlastId: blast.id, createdAt: new Date(spec.sentAt.getTime() + minutes(5)) },
        update: {},
      });
    }
  });
  if (gStatus === 'SENT') {
    for (const [who, status] of spec.recipients) {
      if (status !== 'SENT' && status !== 'BOUNCED') continue;
      w.ledger.push({ channel: 'recruiter', ws: blast.workspaceId, accountId: spec.accountId, person: personEmail(w, who), bounced: status === 'BOUNCED', category: status === 'BOUNCED' ? (spec.bounceCategory ?? 'USER_UNKNOWN') : null, at: spec.sentAt, unsub: false });
    }
  }
}

/** Recruiters still waiting in a send. */
export async function seedWaiting(db: Db, w: World, blast: SeededBlast, n: number) {
  await noFk(db, async (tx) => {
    await tx.recruiterBlastRecipient.createMany({ data: Array.from({ length: n }, (_, i) => ({ id: `${blast.id}_w${i}`, blastId: blast.id, email: personEmail(w, `waiting${i}`), status: 'PENDING' })) });
  });
}

export async function seedSoftBounce(db: Db, w: World, o: { workspaceId: string; who: string; category: string; at: Date; recruiterBlastId?: string; campaignId?: string }) {
  await noFk(db, async (tx) => {
    await tx.softBounce.create({
      data: { organizationId: w.orgId, workspaceId: o.workspaceId, email: personEmail(w, o.who), category: o.category, occurredAt: o.at, ...(o.recruiterBlastId ? { recruiterBlastId: o.recruiterBlastId } : {}), ...(o.campaignId ? { campaignId: o.campaignId } : {}) },
    });
  });
}

export async function seedConversation(db: Db, w: World, o: { workspaceId: string; who: string; accountId: string; status?: string; last: 'HUMAN_REPLY' | 'AUTO_REPLY' | 'OUTBOUND'; at: Date; recruiterBlastId?: string }) {
  const id = uid('cv');
  const email = personEmail(w, o.who);
  await noFk(db, async (tx) => {
    await tx.contact.create({ data: { id: `ct_${id}`, organizationId: w.orgId, workspaceId: o.workspaceId, primaryEmail: email } });
    await tx.conversation.create({
      data: { id, organizationId: w.orgId, workspaceId: o.workspaceId, ownerId: w.users.operator, contactId: `ct_${id}`, recipientEmail: email, subject: `Re: ${o.who}`, emailProviderAccountId: o.accountId, status: o.status ?? 'OPEN', firstMessageAt: new Date(o.at.getTime() - hours(2)), lastMessageAt: o.at, ...(o.recruiterBlastId ? { recruiterBlastId: o.recruiterBlastId } : {}) },
    });
    await tx.conversationMessage.create({ data: { id: `${id}_m1`, conversationId: id, direction: 'OUTBOUND', senderEmail: 'sender@x.example.com', recipientEmail: email, classification: 'UNKNOWN', sentAt: new Date(o.at.getTime() - hours(2)), status: 'SENT' } });
    await tx.conversationMessage.create({
      data: {
        id: `${id}_m2`, conversationId: id, direction: o.last === 'OUTBOUND' ? 'OUTBOUND' : 'INBOUND', senderEmail: o.last === 'OUTBOUND' ? 'sender@x.example.com' : email, recipientEmail: o.last === 'OUTBOUND' ? email : 'sender@x.example.com',
        classification: o.last === 'OUTBOUND' ? 'UNKNOWN' : o.last, sentAt: o.at, receivedAt: o.last === 'OUTBOUND' ? null : o.at, status: o.last === 'OUTBOUND' ? 'SENT' : 'RECEIVED',
      },
    });
  });
  return id;
}

export async function seedOrgSettings(db: Db, w: World, settings: Record<string, unknown>) {
  await noFk(db, async (tx) => {
    await tx.integrationSettings.upsert({ where: { organizationId: w.orgId }, create: { organizationId: w.orgId, settings }, update: { settings } });
  });
}

/**
 * The standard world every cohort test reads. Returns the campaigns and blasts it made, so a test can name them.
 * Window to read it with: the last 30 days (`{ from: now - 30 d, to: now + 1 ms }`).
 */
export async function seedStandard(db: Db, w: World) {
  const { now } = w;
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const n = (prefix: string, count: number, from = 1) => Array.from({ length: count }, (_, i) => `${prefix}${String(i + from).padStart(3, '0')}`);

  // Mailbox a1, campaign C1 (ws1): 40 sends two days ago, 6 hard bounces (3 policy, 1 spam, 2 unknown user), 2 unsubscribes.
  const c1 = await seedCampaign(db, w, { workspaceId: w.ws1, name: 'C1 outreach' });
  await seedSends(db, w, c1, n('p', 40).map((who, i): SendSpec => ({
    who, at: ago(days(2) + minutes(i)), accountId: w.acc.a1,
    ...(i < 3 ? { bounce: { category: 'POLICY_BLOCK' } } : i === 3 ? { bounce: { category: 'SPAM_BLOCK' } } : i < 6 ? { bounce: { category: 'USER_UNKNOWN' } } : {}),
    ...(i === 9 || i === 10 ? { unsubAfterMin: 90 } : {}),
  })));
  // Quick Send Q1 (ws1): 10 sends yesterday from a1, none bounced; q001 unsubscribed; p020 is also emailed here (one person, two channels).
  const q1 = await seedCampaign(db, w, { workspaceId: w.ws1, name: 'Q1 quick', quick: true });
  await seedSends(db, w, q1, [...n('q', 9), 'p020'].map((who, i): SendSpec => ({ who, at: ago(days(1) + minutes(i)), accountId: w.acc.a1, ...(i === 0 ? { unsubAfterMin: 30 } : {}) })));
  // Mailbox a2, campaign C1b (ws1): 50 sends five days ago, one bounce; p015 is emailed again from this mailbox (one person, two sends).
  const c1b = await seedCampaign(db, w, { workspaceId: w.ws1, name: 'C1b nurture' });
  await seedSends(db, w, c1b, [...n('r', 49), 'p015'].map((who, i): SendSpec => ({ who, at: ago(days(5) + minutes(i)), accountId: w.acc.a2, ...(i === 0 ? { bounce: { category: 'USER_UNKNOWN' } } : {}) })));
  // The expired mailbox still carried 5 sends in C1b four days ago.
  await seedSends(db, w, c1b, n('x', 5).map((who, i): SendSpec => ({ who, at: ago(days(4) + minutes(i)), accountId: w.acc.expired })));
  // Workspace two: 35 sends ten days ago from b1, no bounces.
  const c2 = await seedCampaign(db, w, { workspaceId: w.ws2, name: 'C2 other team' });
  await seedSends(db, w, c2, n('w', 35).map((who, i): SendSpec => ({ who, at: ago(days(10) + minutes(i)), accountId: w.acc.b1 })));
  // Outside the 30-day window: 5 sends 45 days ago with one bounce.
  const cold = await seedCampaign(db, w, { workspaceId: w.ws1, name: 'C0 old' });
  await seedSends(db, w, cold, n('o', 5).map((who, i): SendSpec => ({ who, at: ago(days(45) + minutes(i)), accountId: w.acc.a1, ...(i === 0 ? { bounce: { category: 'USER_UNKNOWN' } } : {}) })));

  // Recruiter Bulk Send RB1 (ws1): group 1 from a1 two days ago: 16 sent + 4 bounced; group 2 from a2: 10 sent, 2 skipped; a FAILED group does not count.
  const rb1 = await seedBlast(db, w, { workspaceId: w.ws1, name: 'RB1 drive' });
  await seedRecruiterGroup(db, w, rb1, { seq: 1, accountId: w.acc.a1, sentAt: ago(days(2)), recipients: [...n('rec', 16, 5).map((x): [string, 'SENT'] => [x, 'SENT']), ...n('rec', 4, 1).map((x): [string, 'BOUNCED'] => [x, 'BOUNCED'])], bounceCategory: 'USER_UNKNOWN' });
  await seedRecruiterGroup(db, w, rb1, { seq: 2, accountId: w.acc.a2, sentAt: ago(days(2) - hours(1)), recipients: [...[...n('rec', 9, 30), 'p020'].map((x): [string, 'SENT'] => [x, 'SENT']), ['skip001', 'SKIPPED'], ['skip002', 'SKIPPED']] });
  await seedRecruiterGroup(db, w, rb1, { seq: 3, accountId: w.acc.a1, sentAt: ago(days(2)), status: 'FAILED', recipients: [['failed001', 'FAILED']] });
  // Another team's blast: not in ws1 scope.
  const rb2 = await seedBlast(db, w, { workspaceId: w.ws2, name: 'RB2 other team' });
  await seedRecruiterGroup(db, w, rb2, { seq: 1, accountId: w.acc.b1, sentAt: ago(days(3) + hours(1)), recipients: n('other', 8).map((x): [string, 'SENT'] => [x, 'SENT']) });

  // Soft bounces: five notices for four people in the last 7 days (one for a Recruiter send), one in the other workspace, one old.
  await seedSoftBounce(db, w, { workspaceId: w.ws1, who: 's1', category: 'MAILBOX_FULL', at: ago(days(1)), campaignId: c1.id });
  await seedSoftBounce(db, w, { workspaceId: w.ws1, who: 's2', category: 'MAILBOX_FULL', at: ago(days(2)), campaignId: c1.id });
  await seedSoftBounce(db, w, { workspaceId: w.ws1, who: 's3', category: 'TEMPORARY', at: ago(days(3)), campaignId: c1.id });
  await seedSoftBounce(db, w, { workspaceId: w.ws1, who: 's3', category: 'TEMPORARY', at: ago(days(3) - hours(1)), campaignId: c1.id });
  await seedSoftBounce(db, w, { workspaceId: w.ws1, who: 's4', category: 'TEMPORARY', at: ago(days(4)), recruiterBlastId: rb1.id });
  await seedSoftBounce(db, w, { workspaceId: w.ws2, who: 's5', category: 'TEMPORARY', at: ago(days(2)) });
  await seedSoftBounce(db, w, { workspaceId: w.ws1, who: 's6', category: 'TEMPORARY', at: ago(days(40)) });

  return { c1, q1, c1b, c2, cold, rb1, rb2 };
}

/** Things that are stuck, stale or unanswered, on top of the standard world. */
export async function seedExceptions(db: Db, w: World) {
  const { now } = w;
  const ago = (ms: number) => new Date(now.getTime() - ms);
  // Paused 50 hours ago with mail still queued: stuck (warning). Its last two emails left 60 hours ago.
  const paused = await seedCampaign(db, w, { workspaceId: w.ws1, name: 'Paused outreach', status: 'PAUSED', updatedAt: ago(hours(50)) });
  await seedSends(db, w, paused, [{ who: 'pa1', at: ago(hours(60)), accountId: w.acc.a1 }, { who: 'pa2', at: ago(hours(60)), accountId: w.acc.a1 }]);
  await seedQueued(db, w, paused, 7);
  // Running and sending 10 hours ago: fine.
  const running = await seedCampaign(db, w, { workspaceId: w.ws1, name: 'Running outreach', status: 'RUNNING', updatedAt: ago(hours(10)) });
  await seedSends(db, w, running, [{ who: 'ru1', at: ago(hours(10)), accountId: w.acc.a1 }]);
  await seedQueued(db, w, running, 3);
  // The other workspace's campaign paused for 100 hours: critical, but only in the organisation view.
  const paused2 = await seedCampaign(db, w, { workspaceId: w.ws2, name: 'Paused other team', status: 'PAUSED', updatedAt: ago(hours(100)) });
  await seedQueued(db, w, paused2, 4);
  // Approvals: one waiting 6 hours (listed), one waiting 1 hour (not yet), one approved 8 days ago and never sent.
  await seedCampaign(db, w, { workspaceId: w.ws1, name: 'Waiting 6h', status: 'PENDING_APPROVAL', submittedAt: ago(hours(6)) });
  await seedCampaign(db, w, { workspaceId: w.ws1, name: 'Waiting 1h', status: 'PENDING_APPROVAL', submittedAt: ago(hours(1)) });
  await seedCampaign(db, w, { workspaceId: w.ws1, name: 'Approved long ago', status: 'APPROVED', approvedAt: ago(days(8)) });
  // Recruiter sends: sending 40 hours with nothing sent (stuck); sending for 2 hours with a message 30 minutes ago (fine).
  const stuck = await seedBlast(db, w, { workspaceId: w.ws1, name: 'Stuck recruiter send', status: 'SENDING', startedAt: ago(hours(40)), updatedAt: ago(hours(40)) });
  await seedWaiting(db, w, stuck, 12);
  const fine = await seedBlast(db, w, { workspaceId: w.ws1, name: 'Healthy recruiter send', status: 'SENDING', startedAt: ago(hours(2)), updatedAt: ago(minutes(30)) });
  await seedWaiting(db, w, fine, 5);
  await seedRecruiterGroup(db, w, fine, { seq: 1, accountId: w.acc.a1, sentAt: ago(minutes(30)), recipients: [['hh1', 'SENT'], ['hh2', 'SENT']] });
  // Conversations: a person replied 30 hours ago and nobody answered (listed); we answered last (not); an auto-reply (not); a closed one (not).
  await seedConversation(db, w, { workspaceId: w.ws1, who: 'cv1', accountId: w.acc.a1, last: 'HUMAN_REPLY', at: ago(hours(30)) });
  await seedConversation(db, w, { workspaceId: w.ws1, who: 'cv2', accountId: w.acc.a1, last: 'OUTBOUND', at: ago(hours(30)) });
  await seedConversation(db, w, { workspaceId: w.ws1, who: 'cv3', accountId: w.acc.a1, last: 'AUTO_REPLY', at: ago(hours(30)) });
  await seedConversation(db, w, { workspaceId: w.ws1, who: 'cv4', accountId: w.acc.a1, last: 'HUMAN_REPLY', at: ago(hours(30)), status: 'RESOLVED' });
  return { paused, running, paused2, stuck, fine };
}

/**
 * Recruiter engagement on top of the standard world (only the tests that need it call this: it adds sends to the ledger).
 *   RB1 becomes an individual-copy send: rec005-007 replied, rec008-012 have a counted reading, rec013 only a scanner hit (< 60 s),
 *       rec002 (bounced) has hits that must not count.
 *   RB3 (ws1, Bcc, sent 5 days ago, 10 delivered): f001, f002 replied → 8 due a follow-up.
 *   RB4 (ws1, Bcc, sent 5 days ago, 4 delivered) was followed up by a child send → nobody due.
 */
export async function seedRecruiterEngagement(db: Db, w: World, rb1: SeededBlast) {
  const { now } = w;
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const g1 = `${rb1.id}_g1`;
  const r = (i: number) => `${g1}_r${i}`; // recipients 0-15 are rec005-rec020 (SENT), 16-19 are rec001-004 (BOUNCED)
  await noFk(db, async (tx) => {
    await tx.recruiterBlast.update({ where: { id: rb1.id }, data: { mode: 'INDIVIDUAL' } });
    const sentAt = ago(days(2));
    for (const i of [0, 1, 2]) await tx.recruiterBlastRecipient.update({ where: { id: r(i) }, data: { repliedAt: ago(days(1)) } });
    for (const i of [3, 4, 5, 6, 7]) await tx.recruiterBlastRecipient.update({ where: { id: r(i) }, data: { openCount: 1, openedAt: new Date(sentAt.getTime() + minutes(10)) } });
    await tx.recruiterBlastRecipient.update({ where: { id: r(8) }, data: { openCount: 1, openedAt: new Date(sentAt.getTime() + 20_000) } });
    await tx.recruiterBlastRecipient.update({ where: { id: r(16) }, data: { openCount: 2, openedAt: new Date(sentAt.getTime() + minutes(10)) } });
  });
  const rb3 = await seedBlast(db, w, { workspaceId: w.ws1, name: 'RB3 older drive' });
  await seedRecruiterGroup(db, w, rb3, { seq: 1, accountId: w.acc.a2, sentAt: ago(days(5)), recipients: n10('f', 10).map((x): [string, 'SENT'] => [x, 'SENT']) });
  await noFk(db, async (tx) => {
    for (const i of [0, 1]) await tx.recruiterBlastRecipient.update({ where: { id: `${rb3.id}_g1_r${i}` }, data: { repliedAt: ago(days(4)) } });
  });
  const rb4 = await seedBlast(db, w, { workspaceId: w.ws1, name: 'RB4 followed up' });
  await seedRecruiterGroup(db, w, rb4, { seq: 1, accountId: w.acc.a2, sentAt: ago(days(5)), recipients: n10('g', 4).map((x): [string, 'SENT'] => [x, 'SENT']) });
  await seedBlast(db, w, { workspaceId: w.ws1, name: 'RB4 follow-up round', parentBlastId: rb4.id });
  return { rb3, rb4 };
}
const n10 = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${String(i + 1).padStart(3, '0')}`);
