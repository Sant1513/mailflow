/**
 * Test data for e2e-server.mjs (never used on a real server).
 *
 *   seed   creates a throwaway organisation with a signed-in user (a real database session) and a
 *          disconnected mailbox whose "Gmail tokens" are encrypted with the app's own key, then
 *          prints { token, email, access, refresh } as JSON.
 *   check  with E2E_BASE (the app's address) and E2E_TOKEN: the session cookie must still sign the
 *          same user in, and both stored tokens must still decrypt with this server's key.
 *
 * DATABASE_URL and ENCRYPTION_KEY come from the environment, as for the app.
 */
import crypto from 'node:crypto';
import { Role } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { decryptSecret, encryptSecret } from '@/lib/crypto/secretBox';

const EMAIL = 'e2e-admin@e2e.test';
const ACCESS = 'e2e-access-token-0123456789';
const REFRESH = 'e2e-refresh-token-9876543210';

async function seed() {
  const org = await prisma.organization.create({ data: { name: 'E2E org', allowedDomain: 'e2e.test' } });
  const unit = await prisma.orgUnit.create({ data: { organizationId: org.id, name: 'Team' } });
  const user = await prisma.user.create({
    data: { organizationId: org.id, orgUnitId: unit.id, googleId: 'e2e-google-id', email: EMAIL, name: 'E2E admin', role: Role.SUPER_ADMIN },
  });
  const ws = await prisma.workspace.create({ data: { organizationId: org.id, orgUnitId: unit.id, ownerId: user.id, name: 'E2E workspace' } });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.session.create({ data: { sessionToken: token, userId: user.id, expires: new Date(Date.now() + 24 * 3600_000) } });
  await prisma.emailProviderAccount.create({
    data: {
      organizationId: org.id,
      workspaceId: ws.id,
      userId: user.id,
      provider: 'GMAIL',
      emailAddress: 'e2e-mailbox@e2e.test',
      accessTokenEnc: encryptSecret(ACCESS),
      refreshTokenEnc: encryptSecret(REFRESH),
      status: 'DISCONNECTED', // so no job tries to use the fake tokens
    },
  });
  console.log(JSON.stringify({ token, email: EMAIL, access: ACCESS, refresh: REFRESH }));
}

async function check() {
  const base = process.env.E2E_BASE!;
  const token = process.env.E2E_TOKEN!;
  const cookie = `next-auth.session-token=${token}`;
  const res = await fetch(`${base}/api/auth/session`, { headers: { cookie } });
  const body = (await res.json()) as { user?: { email?: string } };
  if (body.user?.email !== EMAIL) throw new Error(`the session no longer signs ${EMAIL} in: ${JSON.stringify(body).slice(0, 200)}`);
  const acct = await prisma.emailProviderAccount.findFirstOrThrow({ where: { emailAddress: 'e2e-mailbox@e2e.test' } });
  if (decryptSecret(acct.accessTokenEnc!) !== ACCESS) throw new Error('the access token does not decrypt to the original');
  if (decryptSecret(acct.refreshTokenEnc!) !== REFRESH) throw new Error('the refresh token does not decrypt to the original');
  console.log(JSON.stringify({ ok: true, signedInAs: body.user.email, tokensDecrypt: true }));
}

async function main() {
  const mode = process.argv[2];
  if (mode === 'seed') await seed();
  else if (mode === 'check') await check();
  else throw new Error('usage: e2e-fixture.ts seed|check');
}

main()
  .catch((err) => {
    console.error('FIXTURE FAILED:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
