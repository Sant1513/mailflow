import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';

/**
 * "Once a day" for the new scheduled endpoints: the IST day is claimed in IntegrationSettings.settings before anything is sent, in one
 * atomic UPDATE, so two timers (the database timer and the laptop's) cannot both send, and released again when nothing went out so the
 * next call retries. The same pattern as the daily report in lib/digest/dispatch.ts, with its own list of markers (they go into SQL, so
 * the list is fixed; the keys must also be declared in lib/settings/org-schema.ts or the settings parser drops them).
 */
export type AlertMarker = 'lastDeliverabilityDigestOn' | 'lastExceptionsReportOn';

const MARKERS: Record<AlertMarker, { path: Prisma.Sql; key: Prisma.Sql }> = {
  lastDeliverabilityDigestOn: { path: Prisma.raw(`'{lastDeliverabilityDigestOn}'`), key: Prisma.raw(`'lastDeliverabilityDigestOn'`) },
  lastExceptionsReportOn: { path: Prisma.raw(`'{lastExceptionsReportOn}'`), key: Prisma.raw(`'lastExceptionsReportOn'`) },
};

/** Marks `day` as done unless it already is. True = this call does the work. */
export async function claimDay(organizationId: string, marker: AlertMarker, day: string): Promise<boolean> {
  const m = MARKERS[marker];
  await prisma.integrationSettings.upsert({ where: { organizationId }, update: {}, create: { organizationId, settings: {} } });
  const n = await prisma.$executeRaw`
    UPDATE "IntegrationSettings"
    SET "settings" = jsonb_set(COALESCE("settings", '{}'::jsonb), ${m.path}, to_jsonb(${day}::text)), "updatedAt" = now()
    WHERE "organizationId" = ${organizationId} AND COALESCE("settings"->>${m.key}, '') <> ${day}`;
  return n > 0;
}

/** Gives the day back (only if it is still the one we claimed), so a later call tries again. */
export async function releaseDay(organizationId: string, marker: AlertMarker, day: string, previous: string | null): Promise<void> {
  const m = MARKERS[marker];
  await prisma.$executeRaw`
    UPDATE "IntegrationSettings"
    SET "settings" = jsonb_set("settings", ${m.path}, ${previous === null ? Prisma.sql`'null'::jsonb` : Prisma.sql`to_jsonb(${previous}::text)`})
    WHERE "organizationId" = ${organizationId} AND "settings"->>${m.key} = ${day}`;
}
