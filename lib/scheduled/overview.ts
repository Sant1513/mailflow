import { Role, UserStatus } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { getOrgSettings } from '@/lib/settings/org';
import { dailyReportWarning, weeklyReportWarning } from '@/lib/digest/recipients';
import { listRuns, runHealth, type KindHealth, type RunRow } from '@/lib/scheduled/runHistory';

export interface ScheduledOverview {
  generatedAt: string;
  health: KindHealth[];
  runs: RunRow[];
  /** "On, but nobody to send it to" (INS-11), in words. */
  warnings: { report: string; text: string }[];
}

/** What the Super Admin "Scheduled reports" page shows: is each report doing its job, the latest runs, and any report with nobody to send it to. */
export async function scheduledOverview(organizationId: string, now: Date = new Date()): Promise<ScheduledOverview> {
  const settings = await getOrgSettings(organizationId);
  const [health, runs, superAdmins, admins, slack] = await Promise.all([
    runHealth(organizationId, now),
    listRuns(organizationId, { limit: 60 }),
    prisma.user.count({ where: { organizationId, role: Role.SUPER_ADMIN, status: UserStatus.ACTIVE } }),
    prisma.user.count({ where: { organizationId, role: { in: [Role.SUPER_ADMIN, Role.ADMIN] }, status: UserStatus.ACTIVE } }),
    prisma.integrationSettings.findUnique({ where: { organizationId }, select: { slackChannelId: true } }),
  ]);
  const ctx = { superAdmins, admins, slackDefaultChannel: !!slack?.slackChannelId };
  const warnings: ScheduledOverview['warnings'] = [];
  const daily = dailyReportWarning(settings, ctx);
  const weekly = weeklyReportWarning(settings, ctx);
  if (daily) warnings.push({ report: 'Daily report', text: daily });
  if (weekly) warnings.push({ report: 'Weekly report', text: weekly });
  return { generatedAt: now.toISOString(), health, runs, warnings };
}
