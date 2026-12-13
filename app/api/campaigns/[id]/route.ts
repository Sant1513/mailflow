import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db/client';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { requireCanWrite } from '@/lib/permissions/workspace';
import { audit } from '@/lib/audit/log';
import { loadCampaignForSession, senderAccountFor } from '@/lib/campaigns/context';
import { forViewer } from '@/lib/campaigns/reviewerRemarks';
import { CampaignStatus } from '@prisma/client';
import { istDayStart, istYmd } from '@/lib/dates/istRange';

export const GET = withErrorHandling(async (_req, { params }: { params: { id: string } }) => {
  const session = await requireSession();
  const campaign = await loadCampaignForSession(session, params.id);
  if (!campaign) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  if (campaign.workspaceId !== session.workspaceId) {
    // Once per admin, campaign and IST day: the open page refreshes, and each refresh isn't a new view.
    const seenToday = await prisma.auditLog.findFirst({
      where: { actorId: session.userId, action: 'ADMIN_VIEW', targetId: campaign.id, createdAt: { gte: istDayStart(istYmd()) } },
      select: { id: true },
    });
    if (!seenToday) await audit(session, 'ADMIN_VIEW', { targetType: 'Campaign', targetId: campaign.id });
  }

  const sender = await senderAccountFor(campaign);

  // Expose the template's latest version so the UI can detect when a re-sync is available.
  const latestTemplateVersion = await prisma.templateVersion.findFirst({
    where: { templateId: campaign.templateId },
    orderBy: { version: 'desc' },
    select: { id: true, version: true },
  });

  return NextResponse.json({
    campaign: forViewer(campaign, session.role),
    sender: sender ? { emailAddress: sender.emailAddress, status: sender.status } : null,
    viewerRole: session.role,
    viewerIsCreator: campaign.createdById === session.userId,
    latestTemplateVersion,
  });
});

/** Accepts a comma/semicolon/newline separated list or an array. */
const emailListSchema = z
  .union([z.string(), z.array(z.string())])
  .transform((value) =>
    (Array.isArray(value) ? value : value.split(/[,;\n]/))
      .map((e) => e.trim())
      .filter(Boolean)
  )
  .refine((list) => list.every((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)), {
    message: 'One or more addresses are not valid email addresses.',
  })
  .refine((list) => list.length <= 25, { message: 'At most 25 addresses.' });

const patchSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  scheduledAt: z.string().datetime().nullable().optional(),
  // §22. Note there is deliberately no fromEmail: the From address is
  // pinned to the connected mailbox so a campaign cannot spoof a sender.
  fromName: z.string().max(200).nullable().optional(),
  replyTo: z
    .string()
    .email('Reply-To must be a valid email address.')
    .nullable()
    .optional()
    .or(z.literal('').transform(() => null)),
  ccEmails: emailListSchema.optional(),
  bccEmails: emailListSchema.optional(),
  // Dataset / template swaps — only allowed on DRAFT campaigns (§126).
  datasetId: z.string().cuid().optional(),
  templateId: z.string().cuid().optional(),
});

export const PATCH = withErrorHandling(async (req, { params }: { params: { id: string } }) => {
  const session = await requireSession();
  requireCanWrite(session);
  const campaign = await loadCampaignForSession(session, params.id);
  if (!campaign) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  // A campaign that has started sending is immutable — editing it would
  // desynchronize what was actually sent from what the record claims (§126).
  const locked: CampaignStatus[] = [
    CampaignStatus.RUNNING,
    CampaignStatus.COMPLETED,
    CampaignStatus.PARTIALLY_FAILED,
    CampaignStatus.CANCELLED,
  ];
  if (locked.includes(campaign.status)) {
    return NextResponse.json({ error: `A ${campaign.status} campaign cannot be edited.` }, { status: 409 });
  }

  const body = patchSchema.parse(await req.json());

  // Dataset / template swaps only allowed on DRAFT campaigns.
  if ((body.datasetId || body.templateId) && campaign.status !== CampaignStatus.DRAFT) {
    return NextResponse.json({ error: 'Dataset and template can only be changed on DRAFT campaigns.' }, { status: 409 });
  }

  // Resolve the new template's latest version if the template is being swapped.
  let newTemplateVersionId: string | undefined;
  if (body.templateId) {
    const tpl = await prisma.template.findFirst({
      where: { id: body.templateId, workspaceId: campaign.workspaceId },
      include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
    });
    if (!tpl) return NextResponse.json({ error: 'Template not found.' }, { status: 404 });
    if (!tpl.versions[0]) return NextResponse.json({ error: 'Template has no saved versions.' }, { status: 422 });
    newTemplateVersionId = tpl.versions[0].id;
  }

  const updated = await prisma.campaign.update({
    where: { id: campaign.id },
    data: {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.fromName !== undefined ? { fromName: body.fromName } : {}),
      ...(body.replyTo !== undefined ? { replyTo: body.replyTo } : {}),
      ...(body.ccEmails !== undefined ? { ccEmails: body.ccEmails } : {}),
      ...(body.bccEmails !== undefined ? { bccEmails: body.bccEmails } : {}),
      ...(body.scheduledAt !== undefined
        ? {
            scheduledAt: body.scheduledAt ? new Date(body.scheduledAt) : null,
            status: body.scheduledAt ? CampaignStatus.SCHEDULED : campaign.status,
          }
        : {}),
      ...(body.datasetId !== undefined ? { datasetId: body.datasetId } : {}),
      ...(body.templateId !== undefined && newTemplateVersionId
        ? { templateId: body.templateId, templateVersionId: newTemplateVersionId }
        : {}),
    },
  });

  await audit(session, 'CAMPAIGN_UPDATE', { targetType: 'Campaign', targetId: campaign.id, metadata: body });

  return NextResponse.json({ campaign: forViewer(updated, session.role) });
});

export const DELETE = withErrorHandling(async (_req, { params }: { params: { id: string } }) => {
  const session = await requireSession();
  requireCanWrite(session);
  const campaign = await loadCampaignForSession(session, params.id);
  if (!campaign) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const sentCount = await prisma.emailJob.count({ where: { campaignId: campaign.id, status: 'SENT' } });
  if (sentCount > 0) {
    // Sent history must survive (§89/§130) — cancel rather than delete.
    const cancelled = await prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: CampaignStatus.CANCELLED },
    });
    await audit(session, 'CAMPAIGN_CANCEL', {
      targetType: 'Campaign',
      targetId: campaign.id,
      metadata: { reason: 'delete requested but emails were already sent', sentCount },
    });
    return NextResponse.json({
      campaign: cancelled,
      cancelledInsteadOfDeleted: true,
      message: `Cancelled instead of deleted — ${sentCount} email(s) were already sent and their history is preserved.`,
    });
  }

  await prisma.campaign.delete({ where: { id: campaign.id } });
  await audit(session, 'CAMPAIGN_DELETE', { targetType: 'Campaign', targetId: campaign.id });
  return NextResponse.json({ ok: true });
});
