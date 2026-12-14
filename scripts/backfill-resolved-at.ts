/**
 * 🔒 Fills Conversation.resolvedAt for conversations that were resolved BEFORE the column existed (dashboard audit INS-16).
 * This WRITES to existing rows, so it needs the owner's OK and is never run by a deploy. Without --apply it only counts.
 *
 * The time comes from the conversation's own audit trail: the newest CONVERSATION_STATUS_CHANGE to RESOLVED or CLOSED.
 * Most resolved conversations have no such row (66 audit rows for 1,119 resolved on 13 Dec 2026), and those are left NULL:
 * "unknown" is honest, a guessed date (updatedAt moves on every unrelated edit) would put wrong numbers into the daily report.
 *
 *   npx tsx scripts/backfill-resolved-at.ts            report only
 *   npx tsx scripts/backfill-resolved-at.ts --apply    write resolvedAt where an audit row exists (only rows still NULL; safe to re-run)
 *
 * Uses DATABASE_URL from the environment (.env), so point it at a scratch database to rehearse.
 */
import 'dotenv/config';

const apply = process.argv.includes('--apply');

async function main() {
  const { prisma } = await import('../lib/db/client');
  const [row] = await prisma.$queryRaw<{ resolved: bigint; unstamped: bigint; recoverable: bigint }[]>`
    SELECT COUNT(*) FILTER (WHERE c."status" IN ('RESOLVED', 'CLOSED')) AS resolved,
           COUNT(*) FILTER (WHERE c."status" IN ('RESOLVED', 'CLOSED') AND c."resolvedAt" IS NULL) AS unstamped,
           COUNT(*) FILTER (WHERE c."status" IN ('RESOLVED', 'CLOSED') AND c."resolvedAt" IS NULL AND EXISTS (
             SELECT 1 FROM "AuditLog" a WHERE a."targetId" = c."id" AND a."action" = 'CONVERSATION_STATUS_CHANGE' AND a."metadata"->>'to' IN ('RESOLVED', 'CLOSED'))) AS recoverable
    FROM "Conversation" c`;
  console.log(`Resolved or closed conversations: ${row!.resolved}`);
  console.log(`  without resolvedAt:             ${row!.unstamped}`);
  console.log(`  of those with an audit row:     ${row!.recoverable} (these can be filled; the rest stay NULL = unknown)`);
  if (!apply) {
    console.log('Report only. Run again with --apply to write.');
    return;
  }
  const n = await prisma.$executeRaw`
    UPDATE "Conversation" c SET "resolvedAt" = x.at
    FROM (
      SELECT a."targetId" AS id, MAX(a."createdAt") AS at FROM "AuditLog" a
      WHERE a."action" = 'CONVERSATION_STATUS_CHANGE' AND a."metadata"->>'to' IN ('RESOLVED', 'CLOSED') AND a."targetId" IS NOT NULL
      GROUP BY a."targetId"
    ) x
    WHERE c."id" = x.id AND c."status" IN ('RESOLVED', 'CLOSED') AND c."resolvedAt" IS NULL`;
  console.log(`Wrote resolvedAt on ${n} conversation(s).`);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
