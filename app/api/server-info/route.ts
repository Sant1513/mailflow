import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { serverIdentity } from '@/lib/system/serverIdentity';
import { collectHealth } from '@/lib/system/hostHealth';

// Says which machine is serving this request (top-bar badge) and, on the laptop and the Oracle server, how healthy it is
// (the connection pill next to it): CPU, memory, Wi-Fi, how busy the app is, and a `select 1` on the database. The cloud
// (Vercel) has nothing worth reporting, so there it answers with the name only and never touches the database.
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const GET = withErrorHandling(async () => {
  const startedAt = performance.now();
  await requireSession();
  const identity = serverIdentity();
  const headers = { 'cache-control': 'no-store' };
  if (identity.kind !== 'laptop' && identity.kind !== 'oracle') return NextResponse.json(identity, { headers });
  return NextResponse.json({ ...identity, health: await collectHealth(startedAt) }, { headers });
});
