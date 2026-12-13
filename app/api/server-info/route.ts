import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { serverIdentity } from '@/lib/system/serverIdentity';

// No database access: it only says which machine is serving this request (top-bar badge).
export const dynamic = 'force-dynamic';

export const GET = withErrorHandling(async () => {
  await requireSession();
  return NextResponse.json(serverIdentity(), { headers: { 'cache-control': 'no-store' } });
});
