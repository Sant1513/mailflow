import type { PrismaClient } from '@prisma/client';

/**
 * The scratch Postgres the integration tests run against. Never production: the URL must be the throwaway database on
 * port 5515 (or one named in PKG_E_SCRATCH_PORTS), on this machine. Without PKG_E_SCRATCH_DB the integration tests are skipped.
 */
export const scratchUrl = process.env.PKG_E_SCRATCH_DB ?? '';
export const hasScratch = scratchUrl !== '';

export function assertScratch(url: string): void {
  const u = new URL(url);
  const ports = (process.env.PKG_E_SCRATCH_PORTS ?? '5515').split(',');
  if (!['127.0.0.1', 'localhost'].includes(u.hostname) || !ports.includes(u.port) || u.port === '5433') {
    throw new Error(`Refusing to run against ${u.hostname}:${u.port}: the integration tests only run on the scratch database (127.0.0.1:${ports.join('/')}).`);
  }
}

let cached: PrismaClient | null = null;

/** The app's own prisma client (lib/db/client), pointed at the scratch database. Import app modules AFTER calling this. */
export async function scratchPrisma(): Promise<PrismaClient> {
  if (cached) return cached;
  assertScratch(scratchUrl);
  process.env.DATABASE_URL = scratchUrl;
  process.env.DIRECT_URL = scratchUrl;
  const { prisma } = await import('@/lib/db/client');
  cached = prisma;
  return prisma;
}

/** Runs `fn` in one transaction with foreign keys off (scratch only), so a fixture needs just the rows a test reads. */
export async function seed(prisma: PrismaClient, fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<void>): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
      await fn(tx);
    },
    { timeout: 120_000, maxWait: 30_000 },
  );
}

/** Empties every table of the scratch database (it is only ever used by these tests), so each file starts from nothing. */
export async function resetAll(prisma: PrismaClient): Promise<void> {
  assertScratch(scratchUrl);
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE '\\_prisma%'`;
  if (tables.length) await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
}
