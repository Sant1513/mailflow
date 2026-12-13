/**
 * Fills a SCRATCH Postgres with the Home test world and prints session cookies for three fixture users, so the Home and
 * Deliverability & Health pages can be looked at (headless Chrome) without touching the real data.
 *
 *   HOME_TEST_DB=postgresql://postgres:pw@127.0.0.1:5514/maild?schema=public npx tsx scripts/home-ui-fixture.ts out.json
 *
 * Refuses anything but 127.0.0.1:5510-5519 (the live database is never reachable from here). The three users are throwaway
 * (superAdmin / admin / operator of one made-up organisation); `out.json` carries their NextAuth session tokens and the ids.
 * Whose workspace "ws1" is decides what the page opens on, so `--owner admin|operator|superAdmin` re-points it on an existing
 * world (`--world out.json`) instead of seeding again.
 */
import { writeFileSync, readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { seedExceptions, seedRecruiterEngagement, seedStandard, seedWorld } from '../tests/home/seed';

const url = process.env.HOME_TEST_DB ?? '';
if (!/^postgres(ql)?:\/\/[^/]*@?127\.0\.0\.1:551\d\//.test(url)) {
  console.error('HOME_TEST_DB must be a scratch Postgres on 127.0.0.1:5510-5519.');
  process.exit(2);
}
const db = new PrismaClient({ datasources: { db: { url } } });

async function main() {
  const args = process.argv.slice(2);
  const ownerIdx = args.indexOf('--owner');
  const worldIdx = args.indexOf('--world');
  if (ownerIdx >= 0 && worldIdx >= 0) {
    const world = JSON.parse(readFileSync(args[worldIdx + 1]!, 'utf8'));
    const who = args[ownerIdx + 1] as 'admin' | 'operator' | 'superAdmin';
    const id = world.users[who];
    if (!id) throw new Error(`unknown user ${who}`);
    await db.workspace.update({ where: { id: world.ws1 }, data: { ownerId: id } });
    console.log(`ws1 now belongs to ${who}`);
    return;
  }
  const out = args[0];
  if (!out) throw new Error('usage: home-ui-fixture.ts out.json');
  const w = await seedWorld(db);
  const s = await seedStandard(db, w);
  await seedExceptions(db, w);
  await seedRecruiterEngagement(db, w, s.rb1);
  // The Super Admin sees the other team's workspace through its own home workspace: ws2 is owned by operator2, so give the
  // Super Admin ws1 to start with (re-pointed per user with --owner).
  await db.workspace.update({ where: { id: w.ws1 }, data: { ownerId: w.users.superAdmin } });
  const tokens: Record<string, string> = {};
  for (const key of ['superAdmin', 'admin', 'operator'] as const) {
    const sessionToken = crypto.randomBytes(32).toString('hex');
    await db.session.create({ data: { sessionToken, userId: w.users[key], expires: new Date(Date.now() + 6 * 3_600_000) } });
    tokens[key] = sessionToken;
  }
  writeFileSync(out, JSON.stringify({ orgId: w.orgId, ws1: w.ws1, ws2: w.ws2, users: w.users, acc: w.acc, tokens }, null, 2));
  console.log(`seeded organisation ${w.orgId}; wrote ${out}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
