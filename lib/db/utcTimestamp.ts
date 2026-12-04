import { Prisma } from '@prisma/client';

/**
 * A JS Date as the UTC wall-clock `timestamp` our columns store (Prisma writes every DateTime that way).
 *
 * Use this for every Date bound into hand-written SQL (`$queryRaw`) that is compared with a column.
 * A bare `${date}` arrives as `timestamptz`, and Postgres then reads the column's wall-clock in the
 * DATABASE'S OWN time zone — so on a database running in IST every window slides 5½ hours (a
 * "last 7 days" count silently loses its first 5½ hours). With this the comparison is exact in any zone.
 * Prisma's query builder (`where: { createdAt: { gte } }`) is not affected.
 */
export const utcTimestamp = (d: Date): Prisma.Sql => Prisma.sql`(${d}::timestamptz AT TIME ZONE 'UTC')`;
