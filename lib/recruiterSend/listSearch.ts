import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';

/**
 * The search box of "Preview list": a recruiter matches when the text is anywhere in the email, the name, or the
 * value of any uploaded column (or of one chosen column), upper or lower case alike. Each recruiter's whole row is kept
 * in `data` ({ column: value }), which Prisma's filters cannot search without regard to case, so this asks the database
 * directly for the matching ids; the list page, "select all matching" and "delete all matching" then use those ids.
 */

/** The column a search is limited to: one of the list's own columns, otherwise null (every column). */
export function searchColumn(col: string | null | undefined, columns: string[] | null | undefined): string | null {
  const c = (col ?? '').trim();
  return c && (columns ?? []).includes(c) ? c : null;
}

/** The SQL condition for one recruiter row `r`: the text, in one column or in all of them. */
export function searchCondition(q: string, col: string | null, emailColumn: string | null): Prisma.Sql {
  if (col === null) {
    return Prisma.sql`(
      strpos(lower(r."email"), lower(${q}::text)) > 0
      OR strpos(lower(coalesce(r."name", '')), lower(${q}::text)) > 0
      OR EXISTS (
        SELECT 1 FROM jsonb_each_text(CASE WHEN jsonb_typeof(r."data") = 'object' THEN r."data" ELSE '{}'::jsonb END) AS j
        WHERE strpos(lower(j.value), lower(${q}::text)) > 0
      )
    )`;
  }
  // The address column is the recruiter's email itself.
  if (col === emailColumn) return Prisma.sql`strpos(lower(r."email"), lower(${q}::text)) > 0`;
  return Prisma.sql`strpos(lower(coalesce(CASE WHEN jsonb_typeof(r."data") = 'object' THEN r."data" ->> ${col}::text END, '')), lower(${q}::text)) > 0`;
}

/** Ids of the send's recruiters that match the search (at most one send's list: 20,000). */
export async function searchRecipientIds(blast: { id: string; columns: string[] | null; emailColumn: string | null }, q: string, col?: string | null): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT r."id" FROM "RecruiterBlastRecipient" r
    WHERE r."blastId" = ${blast.id} AND ${searchCondition(q, searchColumn(col, blast.columns), blast.emailColumn)}`;
  return rows.map((r) => r.id);
}
