import { NextResponse } from 'next/server';
import { cronAuthorised } from '@/lib/cron/auth';
import { refreshAllReports } from '@/lib/placementReports/refresh';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

/** Hourly (GitHub Actions, every 30 minutes on the laptop server) plus a daily Vercel backstop: read every connected placement sheet again. */
export async function GET(req: Request) {
  if (!cronAuthorised(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json({ refreshed: await refreshAllReports() });
}
